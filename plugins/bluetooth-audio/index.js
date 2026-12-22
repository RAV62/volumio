'use strict';

var fs = require('fs');
var path = require('path');
var http = require('http');
var cp = require('child_process');
var libQ;
try { libQ = require('kew'); } catch (e) { libQ = require('/volumio/node_modules/kew'); }
var PluginUpdater = require('./plugin-update');
var util = require('./lib/util');

var SERVICE = 'bluetooth-audio';
var ENDPOINT = 'music_service/bluetooth-audio';
var BROWSE_URI = 'bluetoothaudio';
var CONFIG_DIR = '/data/configuration/music_service/bluetooth-audio';
var CONFIG_FILE = CONFIG_DIR + '/config.json';
var ASOUND_DIR = CONFIG_DIR + '/asound';
var OUTPUT_CONTRIBUTION = 'volumioBt.volumioBtOut.-1.conf';
var API_HOST = '127.0.0.1';
var API_PORT = 8090;
var SOURCE_ICON = '/albumart?sourceicon=music_service/bluetooth-audio/icons/bt.png';
var UA = 'VolumioBluetoothAudio/0.1';
var UPDATE_SECTION_ID = 'bluetooth_audio_updates';

module.exports = BluetoothAudio;

function BluetoothAudio(context) {
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this._snap = null;
	this._volatileActive = false;
	this._ending = false;
	this._lastPushed = '';
	this._stopped = true;
	this._req = null;
	this._retryTimer = null;
	this._helperAvailable = false;
	this._lastCheckedVersion = '';
	this._outputRouteInstalled = false;
	this._outputMac = '';
	this._outputHealthTimer = null;
	this._outputMiss = 0;
	this._outputStarting = false;
	this._appTransitioning = false;
	this._autoPlayToken = 0;
	this._updater = PluginUpdater.createUpdater({
		repo: 'RAV62/volumio',
		repoPath: 'plugins/bluetooth-audio',
		branch: 'main',
		root: __dirname,
		logger: this.logger,
		userAgent: UA,
		skipFiles: ['config.json', '.gitignore', '.gitattributes'],
		skipPrefixes: ['tests/'],
		binaryPrefixes: ['assets/', 'icons/'],
		runInstall: true,
		restart: true,
		restartDelay: 5000
	});
}

// ----------------------------------------------------------------- config ---

function defaultConfig() {
	return {
		inputKeepCurrentPlaying: true,
		inputResumeAfter: true,
		inputPreferredMac: '',
		inputIdleTimeoutSec: 30,
		inputCodecPreference: 'aptX-HD,aptX,SBC',
		outputPreferredMac: '',
		outputCodec: 'auto',
		outputCodecByDevice: {},
		lastBluetoothTarget: 'input'
	};
}

BluetoothAudio.prototype.getConfigurationFiles = function () {
	return ['config.json'];
};

BluetoothAudio.prototype.getPluginId = function () {
	return ENDPOINT;
};

BluetoothAudio.prototype._ensureConfig = function () {
	try {
		fs.mkdirSync(ASOUND_DIR, { recursive: true });
		if (!fs.existsSync(CONFIG_FILE)) {
			fs.copyFileSync(path.join(__dirname, 'config.json'), CONFIG_FILE);
		}
	} catch (e) {
		this.logger.error('BLUETOOTH-AUDIO: config init failed: ' + (e.message || e));
	}
};

BluetoothAudio.prototype._readConfig = function () {
	var cfg = defaultConfig();
	try {
		var raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
		Object.keys(cfg).forEach(function (key) {
			if (Object.prototype.hasOwnProperty.call(raw, key)) cfg[key] = util.unwrap(raw[key]);
		});
	} catch (e) {
		// defaults are valid
	}
	cfg.inputKeepCurrentPlaying = util.boolValue(cfg.inputKeepCurrentPlaying, true);
	cfg.inputResumeAfter = util.boolValue(cfg.inputResumeAfter, true);
	cfg.inputPreferredMac = util.normalizeMac(cfg.inputPreferredMac);
	cfg.outputPreferredMac = util.normalizeMac(cfg.outputPreferredMac);
	var timeout = parseInt(cfg.inputIdleTimeoutSec, 10);
	if (!isFinite(timeout)) timeout = 30;
	cfg.inputIdleTimeoutSec = Math.max(5, Math.min(600, timeout));
	if (!cfg.outputCodecByDevice || typeof cfg.outputCodecByDevice !== 'object' ||
			Array.isArray(cfg.outputCodecByDevice)) {
		cfg.outputCodecByDevice = {};
	}
	if (typeof cfg.outputCodec !== 'string' || !cfg.outputCodec) cfg.outputCodec = 'auto';
	if (typeof cfg.inputCodecPreference !== 'string' || !cfg.inputCodecPreference) {
		cfg.inputCodecPreference = 'aptX-HD,aptX,SBC';
	}
	if (cfg.lastBluetoothTarget !== 'input' && cfg.lastBluetoothTarget !== 'output') {
		cfg.lastBluetoothTarget = 'input';
	}
	return cfg;
};

BluetoothAudio.prototype._writeConfig = function (cfg) {
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		var tmp = CONFIG_FILE + '.tmp-' + process.pid;
		fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
		fs.renameSync(tmp, CONFIG_FILE);
	} catch (e) {
		this.logger.error('BLUETOOTH-AUDIO: config save failed: ' + (e.message || e));
		throw e;
	}
};

// ---------------------------------------------------------- small helpers ---

BluetoothAudio.prototype._toast = function (level, message) {
	try {
		this.commandRouter.pushToastMessage(level, 'Bluetooth Audio', message);
	} catch (e) {}
};

BluetoothAudio.prototype._kewAsync = function (fn) {
	var self = this;
	var defer = libQ.defer();
	Promise.resolve().then(fn).then(function (result) {
		defer.resolve(result);
	}, function (err) {
		self.logger.error('BLUETOOTH-AUDIO: ' + (err && err.message ? err.message : err));
		defer.reject(err);
	});
	return defer.promise;
};

BluetoothAudio.prototype._delay = function (ms) {
	return new Promise(function (resolve) { setTimeout(resolve, ms); });
};

BluetoothAudio.prototype._pluginVersion = function () {
	try {
		return JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0.0.0';
	} catch (e) {
		return '0.0.0';
	}
};

// ------------------------------------------------------------ helper API ---

BluetoothAudio.prototype._apiRequest = function (method, apiPath, timeoutMs) {
	var self = this;
	return new Promise(function (resolve, reject) {
		var req = http.request({
			host: API_HOST,
			port: API_PORT,
			path: apiPath,
			method: method,
			timeout: timeoutMs || 15000
		}, function (res) {
			var body = '';
			res.setEncoding('utf8');
			res.on('data', function (chunk) { body += chunk; });
			res.on('end', function () {
				var parsed = null;
				try { parsed = body ? JSON.parse(body) : {}; } catch (e) { parsed = { raw: body }; }
				if (res.statusCode >= 400) {
					reject(new Error(parsed && parsed.error ? parsed.error : ('HTTP ' + res.statusCode)));
				} else {
					resolve(parsed || {});
				}
			});
		});
		req.on('timeout', function () { req.destroy(new Error('Таймаут сервиса Bluetooth Audio')); });
		req.on('error', function (err) {
			self._helperAvailable = false;
			reject(err);
		});
		req.end();
	});
};

BluetoothAudio.prototype._apiGet = function (apiPath, timeoutMs) {
	return this._apiRequest('GET', apiPath, timeoutMs);
};

BluetoothAudio.prototype._apiPost = function (apiPath, timeoutMs) {
	return this._apiRequest('POST', apiPath, timeoutMs);
};

// -------------------------------------------------------------- lifecycle ---

BluetoothAudio.prototype.onVolumioStart = function () {
	this._ensureConfig();
	return libQ.resolve({});
};

BluetoothAudio.prototype.onStart = function () {
	var self = this;
	self._stopped = false;
	self._ensureConfig();
	self._registerBrowseSource();
	self._ensureHelper();
	if (self._updater) self._updater.startAutoCheck();
	return self._kewAsync(async function () {
		try {
			await self._apiPost('/api/input/stop?resume=0&source=plugin-start');
		} catch (e) {}
		if (fs.existsSync(path.join(ASOUND_DIR, OUTPUT_CONTRIBUTION))) {
			try {
				await self._removeOutputContribution(true);
				self.logger.warn('BLUETOOTH-AUDIO: removed stale Bluetooth output route at startup');
			} catch (e) {
				self.logger.error('BLUETOOTH-AUDIO: stale route removal failed: ' + (e.message || e));
			}
		}
		try {
			await self._apiPost('/api/output/release');
		} catch (e) {}
		self.connectEvents();
	});
};

BluetoothAudio.prototype.onStop = function () {
	var self = this;
	self._stopped = true;
	if (self._updater) self._updater.stopAutoCheck();
	self._clearOutputHealth();
	if (self._retryTimer) { clearTimeout(self._retryTimer); self._retryTimer = null; }
	if (self._req) { try { self._req.destroy(); } catch (e) {} self._req = null; }
	if (self._volatileActive) self._leaveVolatile();
	self._unregisterBrowseSource();
	return self._kewAsync(async function () {
		try {
			await self._apiPost('/api/input/stop?resume=0&source=plugin-stop');
		} catch (e) {}
		try {
			await self._stopOutputAsync({ silent: true, stopPlayback: false, release: true });
		} catch (e) {
			self.logger.warn('BLUETOOTH-AUDIO: output cleanup on stop failed: ' + (e.message || e));
		}
	});
};

BluetoothAudio.prototype.onRestart = function () {
	var self = this;
	return self.onStop().then(function () { return self.onStart(); });
};

BluetoothAudio.prototype._ensureHelper = function () {
	var self = this;
	cp.exec('systemctl is-active --quiet bluetooth-audio-hub.service', function (err) {
		if (self._stopped) return;
		if (err) {
			cp.exec('sudo systemctl start bluetooth-audio-hub.service', function (err2) {
				if (err2) self.logger.warn('BLUETOOTH-AUDIO: helper start failed: ' + (err2.message || err2));
			});
		}
	});
};

BluetoothAudio.prototype._registerBrowseSource = function () {
	try {
		this.commandRouter.volumioAddToBrowseSources({
			name: 'Bluetooth Audio',
			uri: BROWSE_URI,
			plugin_type: 'music_service',
			plugin_name: SERVICE,
			albumart: SOURCE_ICON
		});
	} catch (e) {
		this.logger.error('BLUETOOTH-AUDIO: registerBrowseSource failed: ' + (e.message || e));
	}
};

BluetoothAudio.prototype._unregisterBrowseSource = function () {
	try {
		this.commandRouter.volumioRemoveToBrowseSources('Bluetooth Audio');
	} catch (e) {}
};

// --------------------------------------------------------------- event bridge

BluetoothAudio.prototype.connectEvents = function () {
	var self = this;
	if (self._stopped) return;
	var buf = '';
	function retry() {
		self._req = null;
		self._helperAvailable = false;
		if (!self._stopped && !self._retryTimer) {
			self._retryTimer = setTimeout(function () {
				self._retryTimer = null;
				self.connectEvents();
			}, 3000);
		}
	}
	function consume(block) {
		block.split('\n').forEach(function (line) {
			if (line.indexOf('data: ') === 0) {
				try { self._handleSnapshot(JSON.parse(line.slice(6))); } catch (e) {
					self.logger.error('BLUETOOTH-AUDIO: bad event: ' + (e.message || e));
				}
			}
		});
	}
	self._req = http.get({ host: API_HOST, port: API_PORT, path: '/api/events' }, function (res) {
		res.setEncoding('utf8');
		res.on('data', function (chunk) {
			buf += chunk;
			var index;
			while ((index = buf.indexOf('\n\n')) >= 0) {
				var block = buf.slice(0, index);
				buf = buf.slice(index + 2);
				consume(block);
			}
		});
		res.on('end', retry);
		res.on('error', retry);
	});
	self._req.on('error', function () {
		if (self._req) { try { self._req.destroy(); } catch (e) {} }
		retry();
	});
};

BluetoothAudio.prototype._handleSnapshot = function (snap) {
	this._snap = snap;
	this._helperAvailable = true;
	if (snap.input && snap.input.active) {
		if (!this._volatileActive) this._enterVolatile(snap);
		if (this._volatileActive) this._pushMeta(snap);
	} else if (this._volatileActive && !this._ending) {
		this._leaveVolatile();
	}
	this._broadcastAppState(snap);
};

BluetoothAudio.prototype._broadcastAppState = function (snap) {
	try {
		this.commandRouter.broadcastMessage('pushBluetoothAudioState', this._appStatePayload(snap));
	} catch (e) {}
};

BluetoothAudio.prototype._appStatePayload = function (snap) {
	var cfg = this._readConfig();
	var state = snap || {};
	var resolved = this._resolveButtonTarget(cfg, state);
	state.lastTarget = resolved.target;
	state.hasPairedInput = resolved.hasPairedInput;
	state.hasPairedOutput = resolved.hasPairedOutput;
	state.hasConnectedInput = resolved.hasConnectedInput;
	state.hasConnectedOutput = resolved.hasConnectedOutput;
	state.targetConnected = resolved.targetConnected;
	// Volumio Browser 0.1.31 and earlier read targetPaired as the visibility
	// gate. Keep that legacy flag equal to real availability for them.
	state.targetPaired = resolved.targetConnected;
	return util.appState(state);
};

BluetoothAudio.prototype._resolveButtonTarget = function (cfg, snap) {
	var state = snap || {};
	var devices = state.devices || [];
	var pairedInputs = devices.filter(function (device) {
		return !!(device.paired && device.audioSource && device.kind !== 'other');
	});
	var pairedOutputs = devices.filter(function (device) {
		return !!(device.paired && device.audioSink);
	});
	var inputs = pairedInputs.filter(function (device) { return !!device.connected; });
	var outputs = pairedOutputs.filter(function (device) { return !!device.connected; });
	function pick(list, preferredMac, lastDevice) {
		var preferred = util.normalizeMac(preferredMac);
		var result = null;
		if (preferred) {
			result = list.find(function (device) { return device.address === preferred; }) || null;
		}
		if (!result && lastDevice && lastDevice.address) {
			result = list.find(function (device) { return device.address === lastDevice.address; }) || null;
		}
		if (!result) {
			result = list.find(function (device) { return !!device.connected; }) || null;
		}
		return result || list[0] || null;
	}
	var inputDevice = pick(inputs, cfg.inputPreferredMac, state.input && state.input.device);
	var outputDevice = pick(outputs, cfg.outputPreferredMac, state.output && state.output.device);
	var requested = cfg.lastBluetoothTarget === 'output' ? 'output' : 'input';
	var target;
	if (requested === 'output') {
		target = outputs.length ? 'output' : (inputs.length ? 'input' : 'output');
	} else {
		target = inputs.length ? 'input' : (outputs.length ? 'output' : 'input');
	}
	return {
		target: target,
		requestedTarget: requested,
		hasPairedInput: pairedInputs.length > 0,
		hasPairedOutput: pairedOutputs.length > 0,
		hasConnectedInput: inputs.length > 0,
		hasConnectedOutput: outputs.length > 0,
		inputDevice: inputDevice,
		outputDevice: outputDevice,
		targetPaired: !!(target === 'output' ? pairedOutputs.length : pairedInputs.length),
		targetConnected: !!(target === 'output' ? outputDevice : inputDevice)
	};
};

BluetoothAudio.prototype._broadcastCurrentAppState = async function () {
	try {
		var snap = await this._apiGet('/api/state', 8000);
		this._snap = snap;
		this._broadcastAppState(snap);
	} catch (e) {}
};

BluetoothAudio.prototype._broadcastNotice = function (snap, notice) {
	var copy = Object.assign({}, snap || {});
	copy.notice = notice;
	this._broadcastAppState(copy);
	return this._appStatePayload(copy);
};

// --------------------------------------------------------- volatile bridge ---

BluetoothAudio.prototype._enterVolatile = function (snap) {
	var self = this;
	var sm = self.commandRouter.stateMachine;
	if (!sm) return;
	self._volatileActive = true;
	self._lastPushed = '';
	try {
		var st = sm.getState();
		if (st && st.service && st.service !== SERVICE && sm.isVolatile) {
			sm.unSetVolatile();
		}
		sm.setConsumeUpdateService(undefined);
		sm.setVolatile({ service: SERVICE, callback: self.onVolumioTookOver.bind(self) });
	} catch (e) {
		self.logger.error('BLUETOOTH-AUDIO: volatile enter failed: ' + (e.message || e));
	}
	var device = (snap.input && snap.input.device) || {};
	self._toast('info', (device.name || 'Телефон') + ' играет через Volumio');
	self.logger.info('BLUETOOTH-AUDIO: volatile mode ON for ' + (device.name || 'Bluetooth device'));
};

// Volumio left volatile mode because the user picked local playback.
BluetoothAudio.prototype.onVolumioTookOver = function () {
	if (this._ending) return;
	this._volatileActive = false;
	this.logger.info('BLUETOOTH-AUDIO: Volumio took over, stopping Bluetooth input');
	this._apiPost('/api/input/stop?resume=0&source=volumio').catch(function (e) {
		this.logger.warn('BLUETOOTH-AUDIO: input stop after Volumio takeover failed: ' + (e.message || e));
	}.bind(this));
};

BluetoothAudio.prototype._leaveVolatile = function () {
	var self = this;
	var sm = self.commandRouter.stateMachine;
	self._volatileActive = false;
	self._ending = true;
	try {
		if (sm && sm.isVolatile && sm.volatileService === SERVICE) {
			sm.unSetVolatile();
			sm.resetVolumioState();
		}
	} catch (e) {
		self.logger.warn('BLUETOOTH-AUDIO: volatile leave failed: ' + (e.message || e));
	} finally {
		self._ending = false;
	}
	self._lastPushed = '';
	self.logger.info('BLUETOOTH-AUDIO: volatile mode OFF');
};

BluetoothAudio.prototype._albumArt = function (artist, album) {
	if (this._albumArtPlugin === undefined) {
		try {
			this._albumArtPlugin = this.commandRouter.pluginManager.getPlugin('miscellanea', 'albumart') || null;
		} catch (e) {
			this._albumArtPlugin = null;
		}
	}
	if (!this._albumArtPlugin || typeof this._albumArtPlugin.getAlbumArt !== 'function') {
		return SOURCE_ICON;
	}
	try {
		return this._albumArtPlugin.getAlbumArt({ artist: artist || '', album: album || '' }, '', 'fa-bluetooth');
	} catch (e) {
		return SOURCE_ICON;
	}
};

BluetoothAudio.prototype._pushMeta = function (snap) {
	var input = (snap && snap.input) || {};
	var device = input.device || {};
	var player = input.player || null;
	var quality = [input.codec, input.rate ? (input.rate / 1000) + ' kHz' : '', input.bits ? input.bits + ' bit' : '']
		.filter(Boolean).join(' · ');
	var hasTrack = !!(player && player.title);
	var isPhone = util.isPhoneDevice(device);
	var title = hasTrack ? player.title : (device.name || 'Bluetooth');
	var artist = hasTrack ? (player.artist || device.name) : (device.name || 'Bluetooth');
	var album = hasTrack
		? [player.album, device.name + (quality ? ' · ' + quality : '')].filter(Boolean).join(' — ')
		: quality;
	var status = input.streamActive ? 'play' : 'pause';
	if (hasTrack && player.status === 'paused') status = 'pause';
	var obj = {
		status: status,
		service: SERVICE,
		title: title,
		artist: artist,
		album: album,
		albumart: hasTrack && (player.artist || player.album)
			? this._albumArt(player.artist, player.album)
			: SOURCE_ICON,
		uri: BROWSE_URI + '/now',
		trackType: (input.codec || 'bt').toLowerCase(),
		seek: hasTrack && player.position ? player.position : 0,
		duration: hasTrack && player.duration ? Math.round(player.duration / 1000) : 0,
		samplerate: input.rate ? (input.rate / 1000) + ' kHz' : '',
		bitdepth: (input.bits || 16) + ' bit',
		channels: 2,
		stream: !hasTrack,
		disableUiControls: false
	};
	var key = JSON.stringify(obj);
	if (key === this._lastPushed) return;
	this._lastPushed = key;
	try {
		this.commandRouter.servicePushState(obj, SERVICE);
	} catch (e) {
		this.logger.warn('BLUETOOTH-AUDIO: servicePushState failed: ' + (e.message || e));
	}
};

BluetoothAudio.prototype._isPhone = function () {
	return !!(this._snap && this._snap.input && util.isPhoneDevice(this._snap.input.device) &&
		this._snap.input.player);
};

BluetoothAudio.prototype._playerCommand = function (cmd) {
	return this._apiPost('/api/player?cmd=' + encodeURIComponent(cmd));
};

// Transport methods used by Volumio while the Bluetooth service is volatile.
BluetoothAudio.prototype.stop = function () {
	return this._kewAsync(async function () {
		await this._apiPost('/api/input/stop?resume=0&source=stop-button');
	}.bind(this));
};

BluetoothAudio.prototype.pause = function () {
	var self = this;
	if (self._isPhone()) {
		return self._kewAsync(function () { return self._playerCommand('pause'); });
	}
	return self.stop();
};

BluetoothAudio.prototype.play = function () {
	var self = this;
	if (self._isPhone()) {
		return self._kewAsync(function () { return self._playerCommand('play'); });
	}
	return libQ.resolve();
};

BluetoothAudio.prototype.resume = BluetoothAudio.prototype.play;

BluetoothAudio.prototype.next = function () {
	var self = this;
	if (self._isPhone()) {
		return self._kewAsync(function () { return self._playerCommand('next'); });
	}
	return libQ.resolve();
};

BluetoothAudio.prototype.previous = function () {
	var self = this;
	if (self._isPhone()) {
		return self._kewAsync(function () { return self._playerCommand('previous'); });
	}
	return libQ.resolve();
};

BluetoothAudio.prototype.seek = function () {
	return libQ.resolve();
};

BluetoothAudio.prototype.isStop = function () { return libQ.resolve(false); };

// --------------------------------------------------------- output routing ---

BluetoothAudio.prototype._rebuildAlsa = function () {
	var self = this;
	var defer = libQ.defer();
	try {
		var result;
		if (typeof self.commandRouter.rebuildALSAConfiguration === 'function') {
			result = self.commandRouter.rebuildALSAConfiguration();
		} else {
			result = self.commandRouter.executeOnPlugin(
				'audio_interface', 'alsa_controller', 'updateALSAConfigFile');
		}
		Promise.resolve(result).then(function () { defer.resolve(); }, function (err) { defer.reject(err); });
	} catch (e) {
		defer.reject(e);
	}
	return defer.promise;
};

BluetoothAudio.prototype._stopPlaybackForRouting = function () {
	var self = this;
	return new Promise(function (resolve) {
		try {
			var result = self.commandRouter.volumioStop();
			if (result && typeof result.then === 'function') {
				result.then(function () { setTimeout(resolve, 700); }, function () { setTimeout(resolve, 700); });
			} else {
				setTimeout(resolve, 700);
			}
		} catch (e) {
			setTimeout(resolve, 700);
		}
	});
};

BluetoothAudio.prototype._volumioRequest = function (apiPath) {
	return new Promise(function (resolve, reject) {
		var req = http.get({
			host: '127.0.0.1',
			port: 3000,
			path: apiPath,
			timeout: 8000
		}, function (res) {
			var body = '';
			res.setEncoding('utf8');
			res.on('data', function (chunk) { body += chunk; });
			res.on('end', function () {
				if (res.statusCode >= 400) {
					reject(new Error('Volumio API HTTP ' + res.statusCode));
				} else {
					try { resolve(body ? JSON.parse(body) : {}); } catch (e) { resolve({}); }
				}
			});
		});
		req.on('timeout', function () { req.destroy(new Error('Таймаут Volumio API')); });
		req.on('error', reject);
	});
};

BluetoothAudio.prototype._volumioWasPlaying = async function () {
	try {
		var state = await this._volumioRequest('/api/v1/getState');
		return !!(state && state.status === 'play');
	} catch (e) {
		return false;
	}
};

BluetoothAudio.prototype._volumioPlay = async function () {
	try {
		await this._volumioRequest('/api/v1/commands/?cmd=play');
		return true;
	} catch (e) {
		this.logger.warn('BLUETOOTH-AUDIO: cannot resume Volumio playback: ' + (e.message || e));
		return false;
	}
};

BluetoothAudio.prototype._cancelAutoPlay = function () {
	this._autoPlayToken = (this._autoPlayToken || 0) + 1;
};

// The ALSA route rebuild restarts MPD, and Volumio needs about five seconds
// to reconnect. A Play command sent earlier is lost, so wait for that window
// and verify that playback actually started before stopping the retry loop.
BluetoothAudio.prototype._schedulePlayback = function () {
	var self = this;
	var token = ++self._autoPlayToken;
	(async function () {
		try {
			self.logger.info('BLUETOOTH-AUDIO: automatic Play scheduled after MPD reconnect');
			await self._delay(6000);
			for (var attempt = 0; attempt < 3; attempt++) {
				if (token !== self._autoPlayToken) return;
				var state = null;
				try { state = await self._volumioRequest('/api/v1/getState'); } catch (e) {}
				if (state && state.status === 'play') {
					self.logger.info('BLUETOOTH-AUDIO: automatic Play: already playing');
					return;
				}
				await self._volumioPlay();
				await self._delay(1500);
				if (token !== self._autoPlayToken) return;
				try { state = await self._volumioRequest('/api/v1/getState'); } catch (e) {}
				if (state && state.status === 'play') {
					self.logger.info('BLUETOOTH-AUDIO: automatic Play started');
					return;
				}
			}
			self.logger.warn('BLUETOOTH-AUDIO: automatic Play did not start playback');
		} catch (e) {
			self.logger.warn('BLUETOOTH-AUDIO: automatic Play failed: ' + (e.message || e));
		}
	})();
};

BluetoothAudio.prototype._removeOutputContribution = async function (rebuild) {
	var target = path.join(ASOUND_DIR, OUTPUT_CONTRIBUTION);
	var existed = false;
	try { existed = fs.existsSync(target); } catch (e) {}
	if (existed) fs.unlinkSync(target);
	if (rebuild && existed) await this._rebuildAlsa();
	return existed;
};

BluetoothAudio.prototype._installOutputContribution = async function (mac) {
	var target = path.join(ASOUND_DIR, OUTPUT_CONTRIBUTION);
	fs.mkdirSync(ASOUND_DIR, { recursive: true });
	fs.writeFileSync(target, util.outputContribution(mac), 'utf8');
	try {
		await this._rebuildAlsa();
		await this._delay(350);
		var conf = '';
		try { conf = fs.readFileSync('/etc/asound.conf', 'utf8'); } catch (e) {}
		if (conf.indexOf('pcm.volumioBt') === -1) {
			throw new Error('Volumio не добавил Bluetooth-маршрут в ALSA');
		}
	} catch (e) {
		try { fs.unlinkSync(target); } catch (e2) {}
		throw e;
	}
};

BluetoothAudio.prototype._clearOutputHealth = function () {
	if (this._outputHealthTimer) {
		clearInterval(this._outputHealthTimer);
		this._outputHealthTimer = null;
	}
	this._outputMiss = 0;
};

BluetoothAudio.prototype._startOutputHealth = function () {
	var self = this;
	self._clearOutputHealth();
	self._outputHealthTimer = setInterval(function () {
		self._checkOutputHealth().catch(function (e) {
			self.logger.warn('BLUETOOTH-AUDIO: output health check failed: ' + (e.message || e));
		});
	}, 4000);
};

BluetoothAudio.prototype._checkOutputHealth = async function () {
	if (this._stopped || !this._outputRouteInstalled) return;
	var snap;
	try { snap = await this._apiGet('/api/state', 8000); } catch (e) { return; }
	if (!snap || !snap.output) return;
	var output = snap.output;
	if (!output.active) {
		await this._stopOutputAsync({
			silent: false, stopPlayback: true, release: false,
			toast: 'Сервис Bluetooth вернул выход на DAC'
		});
		return;
	}
	var connected = !!(output.device && output.device.connected);
	if (!connected) {
		this._outputMiss++;
		if (this._outputMiss >= 2) {
			await this._stopOutputAsync({
				silent: false, stopPlayback: true, release: true,
				toast: 'Наушники отключились — звук возвращён на DAC'
			});
		}
	} else {
		this._outputMiss = 0;
	}
};

BluetoothAudio.prototype._startOutputAsync = async function (silent, options) {
	var self = this;
	var opts = options || {};
	if (self._outputRouteInstalled) {
		var cfgAlready = self._readConfig();
		cfgAlready.lastBluetoothTarget = 'output';
		self._writeConfig(cfgAlready);
		return { ok: true, already: true };
	}
	if (self._outputStarting) throw new Error('Переключение уже выполняется');
	self._cancelAutoPlay();
	self._outputStarting = true;
	try {
		var cfg = self._readConfig();
		var state = await self._apiGet('/api/state', 15000);
		if (state.input && (state.input.active || state.input.armed)) {
			await self._apiPost('/api/input/stop?resume=0&source=output-start');
			await self._delay(400);
			state = await self._apiGet('/api/state', 15000);
		}
		var mac = cfg.outputPreferredMac;
		if (!mac) {
			mac = (state.output && state.output.device && state.output.device.address) || '';
		}
		if (!util.normalizeMac(mac)) {
			throw new Error('Выберите наушники или колонку на странице Bluetooth Audio');
		}
		var codec = cfg.outputCodec || 'auto';
		var prepared = await self._apiPost('/api/output/prepare?mac=' + encodeURIComponent(mac) +
			'&codec=' + encodeURIComponent(codec), 45000);
		if (!prepared || !prepared.ok) {
			throw new Error(prepared && prepared.error ? prepared.error : 'Не удалось подготовить Bluetooth-выход');
		}
		var wasPlaying = opts.autoResume ? await self._volumioWasPlaying() : false;
		await self._stopPlaybackForRouting();
		try {
			await self._installOutputContribution(mac);
		} catch (e) {
			try { await self._apiPost('/api/output/release'); } catch (e2) {}
			throw e;
		}
		self._outputRouteInstalled = true;
		self._outputMac = mac;
		self._startOutputHealth();
		cfg.lastBluetoothTarget = 'output';
		self._writeConfig(cfg);
		if (opts.autoPlay || (wasPlaying && opts.autoResume)) {
			self._schedulePlayback();
		}
		if (!silent) {
			self._toast('success', 'Передача на ' + ((prepared && prepared.codec) || 'Bluetooth') +
				' готова. Нажмите Play.');
		}
		return { ok: true, codec: prepared.codec || '', mac: mac };
	} finally {
		self._outputStarting = false;
	}
};

BluetoothAudio.prototype._stopOutputAsync = async function (options) {
	var self = this;
	var opts = options || {};
	self._cancelAutoPlay();
	self._clearOutputHealth();
	try {
		var wasPlaying = opts.autoResume ? await self._volumioWasPlaying() : false;
		if (opts.stopPlayback !== false) await self._stopPlaybackForRouting();
		await self._removeOutputContribution(opts.rebuild !== false);
		self._outputRouteInstalled = false;
		self._outputMac = '';
		if (opts.release !== false) {
			try { await self._apiPost('/api/output/release'); } catch (e) {}
		}
		if (wasPlaying && opts.autoResume) {
			self._schedulePlayback();
		}
		if (!opts.silent) {
			self._toast('info', opts.toast || 'Звук возвращён на DAC Volumio. Нажмите Play.');
		}
	} finally {
		self._outputRouteInstalled = false;
		self._outputMac = '';
	}
};

// ----------------------------------------------------------- state API/app ---

BluetoothAudio.prototype._appStatePromise = function (payload) {
	var defer = libQ.defer();
	var promise = defer.promise;
	try {
		promise.message = 'pushBluetoothAudioState';
		promise.payload = payload;
	} catch (e) {}
	defer.resolve(payload);
	return promise;
};

BluetoothAudio.prototype._unavailableAppState = function () {
	return {
		available: false,
		mode: 'volumio',
		lastTarget: 'input',
		supportsToggle: true,
		supportsTargetSwitch: true,
		notice: '',
		targetPaired: false,
		targetConnected: false,
		hasPairedInput: false,
		hasPairedOutput: false,
		hasConnectedInput: false,
		hasConnectedOutput: false,
		adapterName: 'Volumio',
		pairingOpen: false,
		pairingUntil: null,
		scanning: false,
		input: {
			state: 'off', armed: false, active: false, starting: false, streamActive: false,
			error: 'Сервис Bluetooth Audio не отвечает', codec: '', rate: null, bits: null,
			kbps: null, device: null, keepCurrentPlaying: true, resumeAfter: true
		},
		output: { active: false, streamReady: false, codec: '', error: '', device: null }
	};
};

BluetoothAudio.prototype.getAppState = function () {
	var self = this;
	var defer = libQ.defer();
	self._apiGet('/api/state', 8000).then(function (snap) {
		self._snap = snap;
		self._broadcastAppState(snap);
		var payload = self._appStatePayload(snap);
		var p = self._appStatePromise(payload);
		try {
			defer.promise.message = p.message;
			defer.promise.payload = p.payload;
		} catch (e) {}
		defer.resolve(payload);
	}, function (err) {
		var payload = self._unavailableAppState();
		self.logger.warn('BLUETOOTH-AUDIO: getAppState: ' + (err.message || err));
		try {
			defer.promise.message = 'pushBluetoothAudioState';
			defer.promise.payload = payload;
		} catch (e) {}
		defer.resolve(payload);
	});
	return defer.promise;
};

BluetoothAudio.prototype.appToggleBluetooth = function () {
	var self = this;
	var defer = libQ.defer();
	(async function () {
		if (self._appTransitioning) {
			var current = self._snap ? self._appStatePayload(self._snap) : self._unavailableAppState();
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = current;
			} catch (e) {}
			defer.resolve(current);
			return;
		}
		self._appTransitioning = true;
		try {
			var snap = await self._apiGet('/api/state', 8000);
			try {
				self.logger.info('BLUETOOTH-AUDIO: app toggle target=' + self._readConfig().lastBluetoothTarget +
					', input=' + !!(snap.input && (snap.input.armed || snap.input.active)) +
					', output=' + !!(snap.output && snap.output.active));
			} catch (e) {}
			var cfg = self._readConfig();
			var resolved = self._resolveButtonTarget(cfg, snap);
			var target = resolved.target;
			var inputActive = !!(snap.input && (snap.input.armed || snap.input.active));
			var outputActive = !!((snap.output && snap.output.active) || self._outputRouteInstalled);
			var current = inputActive ? 'input' : (outputActive ? 'output' : '');
			if (!resolved.inputDevice && !resolved.outputDevice && !current) {
				var idlePayload = self._broadcastNotice(snap, 'Нет подключённого Bluetooth-устройства');
				try {
					defer.promise.message = 'pushBluetoothAudioState';
					defer.promise.payload = idlePayload;
				} catch (e) {}
				defer.resolve(idlePayload);
				return;
			}

			// The button toggles the selected direction. If the other direction
			// is active, the same press stops it and starts the selected one.
			if (current === target) {
				if (target === 'input') {
					await self._apiPost('/api/input/stop?source=app');
				} else {
					await self._stopOutputAsync({
						silent: true, stopPlayback: true, release: true, autoResume: true
					});
				}
			} else if (target === 'output') {
				if (!resolved.outputDevice) {
					throw new Error('Наушники не выбраны в Bluetooth Audio');
				}
				cfg.lastBluetoothTarget = 'output';
				cfg.outputPreferredMac = resolved.outputDevice.address;
				self._writeConfig(cfg);
				await self._startOutputAsync(true, { autoResume: true, autoPlay: true });
			} else {
				if (current === 'output') {
					await self._stopOutputAsync({
						silent: true, stopPlayback: true, release: true, autoResume: false
					});
				}
				if (!resolved.inputDevice) {
					throw new Error('Нет сопряжённого телефона');
				}
				cfg.inputPreferredMac = resolved.inputDevice.address;
				cfg.lastBluetoothTarget = 'input';
				self._writeConfig(cfg);
				var started = await self._apiPost('/api/input/start');
				if (started && started.ok === false) {
					throw new Error(started.error || 'Не удалось включить приём');
				}
			}
			await self._delay(250);
			snap = await self._apiGet('/api/state', 8000);
			self._snap = snap;
			var payload = self._appStatePayload(snap);
			self._broadcastAppState(snap);
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = payload;
			} catch (e) {}
			defer.resolve(payload);
		} catch (err) {
			var state = null;
			try { state = await self._apiGet('/api/state', 8000); } catch (e) {}
			var errorPayload;
			if (state) {
				self._snap = state;
				errorPayload = self._appStatePayload(state);
				errorPayload.input.error = err.message || String(err);
				self._broadcastAppState(state);
			} else {
				errorPayload = self._unavailableAppState();
				errorPayload.input.error = err.message || String(err);
			}
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = errorPayload;
			} catch (e) {}
			defer.resolve(errorPayload);
		} finally {
			self._appTransitioning = false;
		}
	})().catch(function (err) {
		var payload = self._unavailableAppState();
		payload.input.error = err.message || String(err);
		try {
			defer.promise.message = 'pushBluetoothAudioState';
			defer.promise.payload = payload;
		} catch (e) {}
		defer.resolve(payload);
	});
	return defer.promise;
};

BluetoothAudio.prototype.appSwitchBluetoothTarget = function () {
	var self = this;
	var defer = libQ.defer();
	(async function () {
		if (self._appTransitioning) {
			var busy = self._snap
				? self._broadcastNotice(self._snap, 'Переключение уже выполняется')
				: self._unavailableAppState();
			if (!self._snap) busy.notice = 'Переключение уже выполняется';
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = busy;
			} catch (e) {}
			defer.resolve(busy);
			return;
		}
		try {
			var snap = await self._apiGet('/api/state', 8000);
			self._snap = snap;
			var cfg = self._readConfig();
			var resolved = self._resolveButtonTarget(cfg, snap);
			var other = resolved.target === 'input' ? 'output' : 'input';
			var otherDevice = other === 'output' ? resolved.outputDevice : resolved.inputDevice;
			var payload;
			if (otherDevice) {
				if (other === 'output') {
					cfg.outputPreferredMac = otherDevice.address;
					cfg.lastBluetoothTarget = 'output';
				} else {
					cfg.inputPreferredMac = otherDevice.address;
					cfg.lastBluetoothTarget = 'input';
				}
				self._writeConfig(cfg);
				self._broadcastAppState(snap);
				payload = self._appStatePayload(snap);
			} else {
				payload = self._broadcastNotice(snap, 'Нет другого подключённого устройства');
			}
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = payload;
			} catch (e) {}
			defer.resolve(payload);
		} catch (err) {
			var state = null;
			try { state = await self._apiGet('/api/state', 8000); } catch (e) {}
			var errorPayload = state ? self._appStatePayload(state) : self._unavailableAppState();
			if (state) {
				self._snap = state;
				self._broadcastAppState(state);
			}
			errorPayload.input.error = err.message || String(err);
			try {
				defer.promise.message = 'pushBluetoothAudioState';
				defer.promise.payload = errorPayload;
			} catch (e) {}
			defer.resolve(errorPayload);
		}
	})().catch(function (err) {
		var payload = self._unavailableAppState();
		payload.input.error = err.message || String(err);
		try {
			defer.promise.message = 'pushBluetoothAudioState';
			defer.promise.payload = payload;
		} catch (e) {}
		defer.resolve(payload);
	});
	return defer.promise;
};

// Kept for Volumio Browser 0.1.27 and earlier: those builds only know how to
// toggle phone reception.
BluetoothAudio.prototype.appToggleInput = function () {
	var self = this;
	var defer = libQ.defer();
	(async function () {
		var snap = await self._apiGet('/api/state', 8000);
		if (snap.input && (snap.input.armed || snap.input.active)) {
			await self._apiPost('/api/input/stop?source=app');
		} else {
			var cfg = self._readConfig();
			cfg.lastBluetoothTarget = 'input';
			self._writeConfig(cfg);
			await self._apiPost('/api/input/start');
		}
		await self._delay(250);
		snap = await self._apiGet('/api/state', 8000);
		self._snap = snap;
		var payload = self._appStatePayload(snap);
		self._broadcastAppState(snap);
		try {
			defer.promise.message = 'pushBluetoothAudioState';
			defer.promise.payload = payload;
		} catch (e) {}
		defer.resolve(payload);
	})().catch(function (err) {
		var payload = self._unavailableAppState();
		payload.input.error = err.message || String(err);
		try {
			defer.promise.message = 'pushBluetoothAudioState';
			defer.promise.payload = payload;
		} catch (e) {}
		defer.resolve(payload);
	});
	return defer.promise;
};

// ------------------------------------------------------------ public actions

BluetoothAudio.prototype.startInput = function () {
	var self = this;
	return self._kewAsync(async function () {
		var cfg = self._readConfig();
		cfg.lastBluetoothTarget = 'input';
		self._writeConfig(cfg);
		var result = await self._apiPost('/api/input/start');
		if (!result || result.ok === false) throw new Error((result && result.error) || 'Не удалось включить приём');
		await self._broadcastCurrentAppState();
		self._toast('info', 'Ожидаю телефон. Volumio продолжит играть, пока телефон не начнёт поток.');
	});
};

BluetoothAudio.prototype.stopInput = function () {
	var self = this;
	return self._kewAsync(async function () {
		await self._apiPost('/api/input/stop?source=plugin-page');
		self._toast('info', 'Приём Bluetooth остановлен');
	});
};

BluetoothAudio.prototype.stopOutput = function () {
	var self = this;
	return self._kewAsync(async function () {
		await self._stopOutputAsync({ silent: false, stopPlayback: true, release: true });
	});
};

// --------------------------------------------------------------- browse UI ---

function item(title, uri, icon) {
	return { service: SERVICE, type: 'folder', title: title, uri: uri, icon: faIcon(icon || 'fa-bluetooth') };
}

function infoItem(title, icon) {
	return { service: SERVICE, type: 'item-no-menu', title: title, uri: BROWSE_URI, icon: faIcon(icon || 'fa-info-circle') };
}

// Volumio expects full Font Awesome classes (for example "fa fa-phone").
// A bare "fa-phone" is treated as an unknown icon and renders as "?".
function faIcon(icon) {
	var name = String(icon || 'fa-bluetooth').trim();
	if (name.indexOf('fa ') === 0) return name;
	if (name.indexOf('fa-') !== 0) name = 'fa-' + name;
	return 'fa ' + name;
}

BluetoothAudio.prototype._prefix = function (device) {
	if (!device) return '';
	if (device.kind === 'phone' || device.kind === 'computer') return 'Телефон';
	if (device.kind === 'headphones') return 'Наушники';
	if (device.kind === 'speaker') return 'Колонка';
	return 'Устройство';
};

BluetoothAudio.prototype._deviceState = function (device, cfg, snap) {
	var parts = [];
	if (device.connected) parts.push('подключён');
	if (device.paired) parts.push('сопряжён');
	if (device.address === cfg.inputPreferredMac && device.audioSource) parts.push('телефон по умолчанию');
	if (device.address === cfg.outputPreferredMac && device.audioSink) parts.push('наушники по умолчанию');
	return parts.join(', ');
};

BluetoothAudio.prototype._browseRoot = async function () {
	var snap = await this._apiGet('/api/state', 8000);
	var cfg = this._readConfig();
	var input = snap.input || {};
	var output = snap.output || {};
	var inputState;
	if (input.active) {
		inputState = 'Приём: ' + ((input.device && input.device.name) || 'телефон') +
			(input.streamActive ? ' играет' : ' на паузе') + (input.codec ? ' · ' + input.codec : '');
	} else if (input.armed) {
		inputState = 'Приём: ожидание телефона';
	} else {
		inputState = 'Приём выключен' + (input.streamActive ? ' · телефон уже передаёт поток' : '');
	}
	if (input.error) inputState += '\n' + input.error;
	var outputState;
	if (output.active) {
		outputState = 'Передача: ' + ((output.device && output.device.name) || 'Bluetooth') +
			(output.codec ? ' · ' + output.codec : '') +
			(output.streamReady ? '' : ' · ожидание потока');
	} else if (output.error) {
		outputState = 'Передача выключена\n' + output.error;
	} else {
		outputState = 'Передача выключена';
	}

	var actions = [infoItem(inputState, 'fa-phone'), infoItem(outputState, 'fa-headphones')];
	if (output.active || this._outputRouteInstalled) {
		actions.push(infoItem('Приём недоступен, пока звук идёт на наушники', 'fa-info-circle'));
	} else if (input.armed || input.active) {
		actions.push(item('Остановить приём с телефона', BROWSE_URI + '/input/stop', 'fa-stop-circle'));
	} else {
		actions.push(item('Включить приём с телефона', BROWSE_URI + '/input/start', 'fa-phone'));
	}
	if (snap.pairingOpen) {
		actions.push(item('Окно сопряжения открыто — закрыть', BROWSE_URI + '/pair/close', 'fa-bluetooth'));
	} else {
		actions.push(item('Сопрячь новый телефон (2 мин)', BROWSE_URI + '/pair/open', 'fa-bluetooth'));
	}
	var bluetoothStreaming = !!(input.streamActive || output.streamReady);
	if (snap.scanning) {
		actions.push(item('Остановить поиск устройств', BROWSE_URI + '/scan/stop', 'fa-stop-circle'));
	} else if (bluetoothStreaming) {
		actions.push(infoItem('Поиск недоступен во время воспроизведения Bluetooth', 'fa-info-circle'));
	} else {
		actions.push(item('Найти наушники и колонки', BROWSE_URI + '/scan', 'fa-search'));
	}
	if (output.active || this._outputRouteInstalled) {
		actions.push(item('Вернуть звук на DAC Volumio', BROWSE_URI + '/output/stop', 'fa-undo'));
	} else {
		var outDevice = cfg.outputPreferredMac
			? (snap.devices || []).find(function (d) { return d.address === cfg.outputPreferredMac; })
			: null;
		if (outDevice) {
			actions.push(item('Играть на ' + outDevice.name, BROWSE_URI + '/output/start', 'fa-play-circle'));
		} else {
			actions.push(infoItem('Наушники не выбраны', 'fa-headphones'));
		}
	}

	var phones = [];
	var outputs = [];
	(snap.devices || []).forEach(function (device) {
		var state = this._deviceState(device, cfg, snap);
		var title = this._prefix(device) + ': ' + device.name + (state ? ' (' + state + ')' : '');
		if (device.paired && device.audioSource && device.kind !== 'other') {
			phones.push(item(title, BROWSE_URI + '/phone/use/' + device.address, 'fa-mobile'));
		}
		if (device.paired && device.audioSink) {
			outputs.push(item(title, BROWSE_URI + '/headphones/use/' + device.address, 'fa-headphones'));
		} else if (!device.paired && device.audioSink) {
			outputs.push(item('Сопрячь: ' + device.name, BROWSE_URI + '/device/pair/' + device.address, 'fa-plus'));
		}
	}, this);

	var lists = [{
		title: 'Bluetooth Audio',
		icon: faIcon('fa-bluetooth'),
		availableListViews: ['list'],
		items: actions
	}];
	if (phones.length) {
		lists.push({
			title: 'Телефоны',
			icon: faIcon('fa-mobile'),
			availableListViews: ['list'],
			items: phones
		});
	}
	if (outputs.length) {
		lists.push({
			title: 'Наушники и колонки',
			icon: faIcon('fa-headphones'),
			availableListViews: ['list'],
			items: outputs
		});
	}
	if (!snap.pairingOpen && !(snap.devices || []).some(function (d) { return d.audioSink; })) {
		lists.push({
			title: 'Подсказка',
			icon: faIcon('fa-info-circle'),
			availableListViews: ['list'],
			items: [infoItem('Включите наушники в режим сопряжения и нажмите «Найти».')]
		});
	}
	return { navigation: { prev: { uri: '/' }, lists: lists } };
};

BluetoothAudio.prototype._setPreferred = function (kind, mac) {
	var cfg = this._readConfig();
	if (kind === 'input') {
		cfg.inputPreferredMac = mac;
		cfg.lastBluetoothTarget = 'input';
	} else {
		cfg.outputPreferredMac = mac;
		cfg.lastBluetoothTarget = 'output';
	}
	this._writeConfig(cfg);
	try {
		this.logger.info('BLUETOOTH-AUDIO: selected ' + kind + ' ' + mac + ', button target=' + cfg.lastBluetoothTarget);
	} catch (e) {}
};

BluetoothAudio.prototype._executeBrowseAction = async function (rest) {
	var snap = await this._apiGet('/api/state', 8000);
	if (rest === '/input/start') {
		var cfgInput = this._readConfig();
		cfgInput.lastBluetoothTarget = 'input';
		this._writeConfig(cfgInput);
		var started = await this._apiPost('/api/input/start');
		if (started && started.ok === false) throw new Error(started.error || 'Не удалось включить приём');
		return;
	}
	if (rest === '/input/stop') {
		await this._apiPost('/api/input/stop?source=browse');
		return;
	}
	if (rest === '/pair/open') {
		await this._apiPost('/api/pair?sec=120');
		return;
	}
	if (rest === '/pair/close') {
		await this._apiPost('/api/pair/close');
		return;
	}
	if (rest === '/scan') {
		var scanStarted = await this._apiPost('/api/scan?sec=10');
		if (scanStarted && scanStarted.ok === false) {
			throw new Error(scanStarted.error || 'Не удалось начать поиск устройств');
		}
		// Volumio does not redraw a browse page by itself. Wait for the inquiry to
		// finish, so the user sees the found devices rather than an outdated
		// "Идёт поиск…" row that starts another scan when tapped again.
		var scanUntil = Date.now() + 18000;
		while (Date.now() < scanUntil) {
			await this._delay(400);
			var scanState = await this._apiGet('/api/state', 4000);
			if (!scanState.scanning) break;
		}
		return;
	}
	if (rest === '/scan/stop') {
		await this._apiPost('/api/scan/stop');
		return;
	}
	if (rest === '/output/start') {
		await this._startOutputAsync(false);
		return;
	}
	if (rest === '/output/stop') {
		await this._stopOutputAsync({ silent: false, stopPlayback: true, release: true });
		return;
	}
	var match = rest.match(/^\/phone\/use\/([0-9A-Fa-f:]{17})$/);
	if (match) {
		if (snap.input && snap.input.active) throw new Error('Сначала остановите приём с телефона');
		var phoneMac = util.normalizeMac(match[1]);
		if (!phoneMac) throw new Error('Некорректный Bluetooth-адрес');
		this._setPreferred('input', phoneMac);
		return;
	}
	match = rest.match(/^\/headphones\/use\/([0-9A-Fa-f:]{17})$/);
	if (match) {
		if (snap.output && snap.output.active) throw new Error('Сначала верните звук на DAC');
		var hpMac = util.normalizeMac(match[1]);
		if (!hpMac) throw new Error('Некорректный Bluetooth-адрес');
		this._setPreferred('output', hpMac);
		return;
	}
	match = rest.match(/^\/device\/pair\/([0-9A-Fa-f:]{17})$/);
	if (match) {
		var pairMac = util.normalizeMac(match[1]);
		if (!pairMac) throw new Error('Некорректный Bluetooth-адрес');
		await this._apiPost('/api/pair?sec=120');
		var paired = await this._apiPost('/api/device/pair?mac=' + encodeURIComponent(pairMac), 60000);
		if (paired && paired.ok === false) throw new Error(paired.error || 'Не удалось сопрячь устройство');
		var connected = await this._apiPost('/api/device/connect?mac=' + encodeURIComponent(pairMac), 45000);
		if (connected && connected.ok === false) throw new Error(connected.error || 'Устройство сопряжено, но не подключилось');
		snap = await this._apiGet('/api/state', 8000);
		var device = (snap.devices || []).find(function (d) { return d.address === pairMac; });
		if (device && device.audioSink) this._setPreferred('output', pairMac);
		return;
	}
	throw new Error('Неизвестное действие Bluetooth Audio');
};

BluetoothAudio.prototype.handleBrowseUri = function (uri) {
	var self = this;
	return self._kewAsync(async function () {
		var rest = String(uri || '');
		if (rest.indexOf(BROWSE_URI) === 0) rest = rest.slice(BROWSE_URI.length);
		if (rest && rest !== '/now' && rest !== '/') {
			try {
				await self._executeBrowseAction(rest);
				await self._broadcastCurrentAppState();
			} catch (e) {
				self._toast('error', e.message || String(e));
				self.logger.warn('BLUETOOTH-AUDIO: browse action ' + rest + ': ' + (e.message || e));
			}
			await self._delay(300);
		}
		try {
			return await self._browseRoot();
		} catch (e) {
			var error = 'Сервис Bluetooth Audio не отвечает: ' + (e.message || e);
			return {
				navigation: {
					prev: { uri: '/' },
					lists: [{
						title: 'Bluetooth Audio',
						icon: faIcon('fa-bluetooth'),
						availableListViews: ['list'],
						items: [infoItem(error, 'fa-exclamation-triangle')]
					}]
				}
			};
		}
	});
};

BluetoothAudio.prototype.explodeUri = function () { return libQ.resolve([]); };
BluetoothAudio.prototype.search = function () { return libQ.resolve([]); };
BluetoothAudio.prototype.clearAddPlayTrack = function () { return libQ.resolve(); };

// ------------------------------------------------------------ settings UI ---

BluetoothAudio.prototype._label = function (id, label, description) {
	return { id: id, element: 'label', type: 'label', label: label, description: description || '' };
};

BluetoothAudio.prototype._button = function (id, label, method) {
	return {
		id: id, element: 'button', type: 'button', label: label,
		onClick: { type: 'plugin', endpoint: ENDPOINT, method: method }
	};
};

BluetoothAudio.prototype._deviceOptions = function (devices, filter, current, autoLabel) {
	var options = [{ value: '', label: autoLabel }];
	(devices || []).forEach(function (device) {
		if (!filter(device)) return;
		options.push({
			value: device.address,
			label: device.name + ' (' + device.address + ')' + (device.connected ? ' · подключён' : '')
		});
	});
	if (current && !options.some(function (option) { return option.value === current; })) {
		options.push({ value: current, label: current });
	}
	return options;
};

BluetoothAudio.prototype._statusText = function (snap) {
	if (!snap) return 'Сервис Bluetooth Audio не отвечает. Попробуйте переустановить плагин или перезапустить Volumio.';
	var input = snap.input || {};
	var output = snap.output || {};
	var lines = [];
	if (input.active) {
		lines.push('Приём: ' + ((input.device && input.device.name) || 'телефон') +
			(input.streamActive ? ' играет' : ' — ожидание потока') +
			(input.codec ? ' · ' + input.codec : ''));
	} else if (input.armed) {
		lines.push('Приём: ожидание телефона. Текущий источник Volumio продолжает играть.');
	} else {
		lines.push('Приём выключен.' + (input.streamActive ? ' Телефон уже передаёт поток — нажмите включение.' : ''));
	}
	if (input.error) lines.push('Приём: ' + input.error);
	if (output.active) {
		lines.push('Передача: ' + ((output.device && output.device.name) || 'Bluetooth') +
			(output.codec ? ' · ' + output.codec : '') +
			(output.streamReady ? '' : ' · ожидание потока'));
	} else {
		lines.push('Передача выключена.' + (output.error ? ' ' + output.error : ''));
	}
	lines.push('Адаптер: ' + (snap.adapter_name || 'Volumio') +
		(snap.pairingOpen ? ' · окно сопряжения открыто' : '') +
		(snap.scanning ? ' · идёт поиск устройств' : ''));
	return lines.join('\n');
};

BluetoothAudio.prototype._buildSettingsUI = function (cfg, snap) {
	var devices = (snap && snap.devices) || [];
	var sections = [];
	var input = (snap && snap.input) || {};
	var output = (snap && snap.output) || {};
	var buttons = [];
	if (input.armed || input.active) buttons.push(this._button('btn_stop_input', 'Остановить приём', 'stopInput'));
	if (output.active || this._outputRouteInstalled) {
		buttons.push(this._button('btn_stop_output', 'Вернуть звук на DAC', 'stopOutput'));
	}

	sections.push({
		id: 'bluetooth_audio_status',
		element: 'section',
		label: 'Состояние',
		icon: faIcon('fa-info-circle'),
		description: 'Ежедневное управление: плитка «Bluetooth Audio» в сетке Volumio или кнопка Bluetooth в Volumio Browser. Здесь остаются настройки и аварийный возврат на DAC.',
		content: [this._label('status_text', 'Сейчас', this._statusText(snap))].concat(buttons)
	});

	var content = [
		{
			id: 'inputKeepCurrentPlaying',
			element: 'switch',
			type: 'boolean',
			label: 'Не прерывать текущий звук до начала потока телефона',
			description: 'Volumio уступит DAC только при реальном A2DP-потоке. Если выключить, приём сразу остановит текущий источник.',
			value: cfg.inputKeepCurrentPlaying
		},
		{
			id: 'inputResumeAfter',
			element: 'switch',
			type: 'boolean',
			label: 'Возобновлять источник Volumio после выхода из приёма',
			description: 'Возобновляется только то, что играло до входа в режим приёма.',
			value: cfg.inputResumeAfter
		},
		{
			id: 'inputIdleTimeoutSec',
			element: 'input',
			type: 'text',
			label: 'Таймаут простоя приёма, секунд',
			description: 'Через сколько секунд без потока вернуть DAC, если телефон остаётся подключён. От 5 до 600.',
			value: String(cfg.inputIdleTimeoutSec)
		},
		{
			id: 'inputPreferredMac',
			element: 'select',
			type: 'select',
			label: 'Телефон для приёма',
			description: 'Используется кнопкой Bluetooth, плиткой и автоподключением.',
			options: this._deviceOptions(devices, function (d) { return d.audioSource; },
				cfg.inputPreferredMac, 'Автоматически (последний)'),
			value: cfg.inputPreferredMac
		},
		{
			id: 'outputPreferredMac',
			element: 'select',
			type: 'select',
			label: 'Наушники или колонка',
			description: 'Необязательно. Устройство можно выбрать и на плитке после поиска.',
			options: this._deviceOptions(devices, function (d) { return d.audioSink; },
				cfg.outputPreferredMac, 'Не выбрано'),
			value: cfg.outputPreferredMac
		},
		{
			id: 'outputCodec',
			element: 'select',
			type: 'select',
			label: 'Кодек передачи',
			description: 'Авто: LDAC → aptX HD → aptX → SBC. Явный выбор не откатывается молча на другой кодек.',
			options: [
				{ value: 'auto', label: 'Автоматически (лучший доступный)' },
				{ value: 'LDAC', label: 'LDAC' },
				{ value: 'aptX-HD', label: 'aptX HD' },
				{ value: 'aptX', label: 'aptX' },
				{ value: 'SBC', label: 'SBC' }
			],
			value: cfg.outputCodec
		}
	];
	sections.push({
		id: 'bluetooth_audio_settings',
		element: 'section',
		label: 'Настройки',
		icon: faIcon('fa-sliders'),
		description: 'Кодеки приёма определяются BlueALSA и телефоном. Для iPhone в этой версии доступен SBC.',
		onSave: { type: 'controller', endpoint: ENDPOINT, method: 'saveSettings' },
		saveButton: {
			label: 'Сохранить',
			data: ['inputKeepCurrentPlaying', 'inputResumeAfter', 'inputIdleTimeoutSec',
				'inputPreferredMac', 'outputPreferredMac', 'outputCodec']
		},
		content: content
	});
	sections.push({
		id: UPDATE_SECTION_ID,
		element: 'section',
		label: 'Обновления',
		icon: faIcon('fa-refresh'),
		description: 'Установлена версия ' + this._pluginVersion() + '.' +
			(this._lastCheckedVersion ? ' На GitHub: ' + this._lastCheckedVersion + '.' : ''),
		content: [
			this._button('btn_check_update', 'Проверить обновления', 'checkForUpdate'),
			this._button('btn_update_plugin', 'Обновить и перезапустить', 'updatePlugin')
		]
	});

	return {
		page: { label: 'Bluetooth Audio', icon: faIcon('fa-bluetooth') },
		sections: sections
	};
};

BluetoothAudio.prototype._pushUIConfig = function () {
	var self = this;
	try {
		self.getUIConfig().then(function (conf) {
			self.commandRouter.broadcastMessage('pushUiConfig', conf);
		}).fail(function () {});
	} catch (e) {}
};

BluetoothAudio.prototype.getUIConfig = function () {
	var self = this;
	return self._kewAsync(async function () {
		self._ensureConfig();
		var snap = null;
		try {
			snap = await self._apiGet('/api/state', 8000);
			self._snap = snap;
		} catch (e) {}
		return self._buildSettingsUI(self._readConfig(), snap);
	});
};

BluetoothAudio.prototype.saveSettings = function (data) {
	var self = this;
	return self._kewAsync(async function () {
		var cfg = self._readConfig();
		function value(key, fallback) {
			var v = util.pick(data, key, fallback);
			if (v && typeof v === 'object') {
				if (Object.prototype.hasOwnProperty.call(v, 'value')) v = v.value;
				else if (Object.prototype.hasOwnProperty.call(v, 'id')) v = v.id;
			}
			return v === undefined || v === null ? fallback : v;
		}
		cfg.inputKeepCurrentPlaying = util.boolValue(value('inputKeepCurrentPlaying', cfg.inputKeepCurrentPlaying), true);
		cfg.inputResumeAfter = util.boolValue(value('inputResumeAfter', cfg.inputResumeAfter), true);
		var timeout = parseInt(value('inputIdleTimeoutSec', cfg.inputIdleTimeoutSec), 10);
		if (!isFinite(timeout)) timeout = cfg.inputIdleTimeoutSec;
		cfg.inputIdleTimeoutSec = Math.max(5, Math.min(600, timeout));
		var oldInputMac = cfg.inputPreferredMac;
		var oldOutputMac = cfg.outputPreferredMac;
		cfg.inputPreferredMac = util.normalizeMac(value('inputPreferredMac', cfg.inputPreferredMac));
		cfg.outputPreferredMac = util.normalizeMac(value('outputPreferredMac', cfg.outputPreferredMac));
		if (cfg.inputPreferredMac !== oldInputMac) cfg.lastBluetoothTarget = 'input';
		if (cfg.outputPreferredMac !== oldOutputMac) cfg.lastBluetoothTarget = 'output';
		var codec = String(value('outputCodec', cfg.outputCodec) || 'auto');
		if (['auto', 'LDAC', 'aptX-HD', 'aptX', 'SBC'].indexOf(codec) === -1) codec = 'auto';
		cfg.outputCodec = codec;
		self._writeConfig(cfg);
		await self._broadcastCurrentAppState();
		self._toast('success', 'Настройки Bluetooth Audio сохранены');
		self._pushUIConfig();
		return cfg;
	});
};

// --------------------------------------------------------------- updater ----

BluetoothAudio.prototype._updatesDescription = function () {
	var text = 'Установлена версия ' + this._pluginVersion() + '.';
	if (this._lastCheckedVersion) text += ' На GitHub: ' + this._lastCheckedVersion + '.';
	else text += ' Для проверки нажмите «Проверить обновления».';
	return text;
};

BluetoothAudio.prototype.checkForUpdate = function () {
	var self = this;
	var defer = libQ.defer();
	var localVersion = self._pluginVersion();
	self._updater.checkForUpdate(function (err, info) {
		if (err) {
			self.logger.error('BLUETOOTH-AUDIO: checkForUpdate: ' + (err.message || err));
			self._toast('error', 'Не удалось проверить обновления: ' + (err.message || err));
			defer.resolve();
			return;
		}
		self._lastCheckedVersion = info.remoteVersion;
		var cmp = PluginUpdater.compareVersions(info.remoteVersion, localVersion);
		if (cmp > 0) self._toast('success', 'Доступно обновление: ' + info.remoteVersion + ' (установлена ' + localVersion + ').');
		else if (cmp === 0) self._toast('success', 'Обновлений нет: установлена ' + localVersion + '.');
		else self._toast('success', 'На GitHub ' + info.remoteVersion + ', локально ' + localVersion + '.');
		self._pushUIConfig();
		defer.resolve();
	});
	return defer.promise;
};

BluetoothAudio.prototype.updatePlugin = function () {
	var self = this;
	var defer = libQ.defer();
	self._updater.update(function (err, result) {
		if (err) {
			self.logger.error('BLUETOOTH-AUDIO: updatePlugin: ' + (err.message || err));
			self._toast('error', 'Обновление не удалось: ' + (err.message || err) + '. Установленная версия не изменена.');
			defer.resolve();
			return;
		}
		if (!result.updated) {
			self._toast('success', 'Все файлы актуальны: установлена ' + self._pluginVersion() + '.');
			defer.resolve();
			return;
		}
		self._toast('success', 'Обновление до ' + result.version + ' установлено. Перезапуск через 5 секунд...');
		defer.resolve();
	});
	return defer.promise;
};
