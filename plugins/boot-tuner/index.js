'use strict';

var fs = require('fs');
var path = require('path');
var os = require('os');
var cp = require('child_process');
var libQ = require('/volumio/node_modules/kew');
var PluginUpdater = require('./plugin-update');
var BT = require('./lib/boot-tuner');
var DiagnosticLog = require('./diagnostic-log.js');
var WinstonTransport = null;
try {
	WinstonTransport = require('/volumio/node_modules/winston-transport');
} catch (e) {
	WinstonTransport = null;
}

var CATEGORY = 'system_controller';
var NAME = 'boot-tuner';
var ENDPOINT = CATEGORY + '/' + NAME;
var DATA_DIR = '/data/configuration/' + CATEGORY + '/' + NAME;
var STATE_FILE = DATA_DIR + '/state.json';
var BACKUP_DIR = DATA_DIR + '/backups';
var CMDLINE = '/boot/cmdline.txt';
var SUDO = '/usr/bin/sudo';
var SYSTEMCTL = '/bin/systemctl';
var MYVOLUMIO = '/myvolumio/app/myvolumio-pluginmanager';
var MYVOLUMIO_DISABLED = MYVOLUMIO + '.disabled';
var WS_INDEX = '/volumio/app/plugins/user_interface/websocket/index.js';
var WS_BACKUP = path.join(BACKUP_DIR, 'websocket.index.js.orig');
var WS_MARKER = '/* BOOT-TUNER: plugin store login prompt suppressed */';
var UI_APP_DIRS = [
	'/volumio/http/wizard/scripts',
	'/volumio/http/www/scripts',
	'/volumio/http/www3/scripts',
	'/volumio/http/www4/scripts'
];
var UI_MARKER = '/* BOOT-TUNER: MyVolumio UI auth disabled */';
var UI_AUTH_INIT_ORIG = 'this.initFirebase().then(function(){e.initServices(),e.startAuthListening()})';
var UI_AUTH_INIT_PATCHED = 'this.initFirebase().then(function(){e.initServices()})';
var UI_ERROR_MODAL_ORIG = 'key:"openDefaultErrorModal",value:function(){';
var UI_ERROR_MODAL_PATCHED = 'key:"openDefaultErrorModal",value:function(){return;';
var NETWORK_CONFIG = '/data/configuration/system_controller/network/config.json';
var WIRELESS_JS = '/volumio/app/plugins/system_controller/network/wireless.js';
var WIRELESS_DROPIN_DIR = '/etc/systemd/system/wireless.service.d';
var WIRELESS_DROPIN = WIRELESS_DROPIN_DIR + '/regdomain.conf';
var WIRELESS_DROPIN_TEXT = '[Service]\nExecStartPre=/sbin/iw reg set RU\n';
var PLUGINS_FILE = '/data/configuration/plugins.json';
var UA = 'RAV62-Volumio-BootTuner/1.0';
// Тост в WebUI живёт около 5 секунд. Показываем только один стартовый тост и
// итог, причём итог — не раньше чем через 1,8 с, чтобы карточки не наложились.
var TOAST_GAP_MS = 1800;
// Короткая пауза после отправки, чтобы Socket.IO успел отдать тост до
// следующей блокирующей операции spawnSync.
var TOAST_FLUSH_MS = 100;

var TOGGLES = [
	{
		id: 'bootdelay',
		label: 'Быстрее стартовать',
		description: 'Убирает 6-секундную паузу перед началом загрузки. В результате устройство начнёт включаться быстрее; музыка, сеть и настройки не меняются. Технически: bootdelay=7 → 1.'
	},
	{
		id: 'splash',
		label: 'Не показывать заставку Volumio при включении',
		description: 'При старте не будет логотипа Volumio на экране. Если экран не подключён, разницы не заметно. Технически: убрать splash из /boot/cmdline.txt.'
	},
	{
		id: 'plymouth',
		label: 'Отключить экран загрузки (Plymouth)',
		description: 'Убирает графическую заставку загрузки; старт становится чуть быстрее. В результате отключается Plymouth. Технически: plymouth.enable=0.'
	},
	{
		id: 'samba',
		label: 'Отключить сетевой доступ к файлам (Samba)',
		description: 'Если вы не открываете папки Volumio с компьютера по сети, это можно выключить. В результате перестанет работать сетевая папка Samba; радио, Звук и приложение продолжат работать. Технически: smbd, nmbd, winbind, samba-ad-dc.'
	},
	{
		id: 'myvolumio',
		label: 'Отключить облако MyVolumio и магазин плагинов',
		description: 'Выключает вход в MyVolumio и магазин плагинов; окно входа в магазин и ошибки MyVolumio в интерфейсе больше не появятся. Радио и Звук работают локально. Ускоряет запуск до 25 секунд. Технически: myvolumio-pluginmanager → .disabled, отключение входа и фоновой авторизации в web-интерфейсе; для применения нужна перезагрузка.'
	},
	{
		id: 'upnp',
		label: 'Отключить приём музыки по UPnP/DLNA',
		description: 'Если вы не отправляете музыку на Volumio из BubbleUPnP, mconnect, Windows или других DLNA-программ, это можно выключить. В результате отключится приём по UPnP/DLNA. Технически: плагин upnp и upmpdcli.'
	},
	{
		id: 'upnp_browser',
		label: 'Отключить просмотр DLNA-серверов',
		description: 'Если вам не нужен список медиасерверов в Volumio, можно выключить. В результате пропадёт просмотр DLNA-серверов. Технически: плагин upnp_browser.'
	},
	{
		id: 'airplay',
		label: 'Отключить AirPlay',
		description: 'Если вы не управляете музыкой с iPhone, iPad или Mac через AirPlay, это можно выключить. В результате AirPlay перестанет работать. Технически: плагин airplay_emulation и shairport-sync.'
	},
	{
		id: 'bluetooth',
		label: 'Отключить Bluetooth',
		description: 'Если Bluetooth-колонки и наушники не используются, можно выключить. В результате отключится Bluetooth. Технически: сервисы bluetooth, bluealsa, hciuart.'
	},
	{
		id: 'wireless',
		label: 'Ускорить подключение к Wi-Fi',
		description: 'Volumio быстрее находит вашу Wi-Fi сеть и подключается. В результате изменится только патч Wi-Fi; остальные функции не затрагиваются. Технически: пропуск regdomain-скана, сокращение паузы, drop-in regdomain RU; патч применяется, только если wireless.js совпадает с известным оригиналом.'
	}
];

var SERVICE_GROUPS = {
	samba: ['smbd.service', 'nmbd.service', 'winbind.service', 'samba-ad-dc.service'],
	bluetooth: ['bluetooth.service', 'bluealsa.service', 'hciuart.service']
};

var PLUGIN_GROUPS = {
	upnp: {category: 'audio_interface', plugin: 'upnp', service: 'upmpdcli.service'},
	upnp_browser: {category: 'music_service', plugin: 'upnp_browser', service: null},
	airplay: {category: 'music_service', plugin: 'airplay_emulation', service: 'shairport-sync.service'}
};
var PLUGIN_NAMES = {
	upnp: 'UPnP/DLNA',
	upnp_browser: 'UPnP Browser',
	airplay: 'AirPlay'
};

module.exports = BootTuner;

function BootTuner(context) {
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this._diagnostics = new DiagnosticLog({
		file: path.join(DATA_DIR, 'diagnostic.log'),
		process: process,
		logger: this.logger,
		Transport: WinstonTransport
	});
	this._busy = false;
	this._testTimer = null;
	this._testAttempts = 0;
	this._updater = PluginUpdater.createUpdater({
		repo: 'RAV62/volumio',
		repoPath: 'plugins/boot-tuner',
		branch: 'main',
		root: __dirname,
		logger: this.logger,
		userAgent: UA,
		skipFiles: ['config.json', '.gitignore', '.gitattributes'],
		skipPrefixes: ['screenshots/'],
		binaryPrefixes: ['assets/'],
		optionalPrefixes: ['assets/'],
		runInstall: true,
		restart: true,
		restartDelay: 5000
	});
}

BootTuner.prototype.getConfigurationFiles = function () {
	return ['config.json'];
};

BootTuner.prototype.getPluginId = function () {
	return ENDPOINT;
};

BootTuner.prototype._defaultState = function () {
	return {
		desired: null,
		autoReapply: false,
		systemVersion: '',
		systemBuild: '',
		systemVersionPrevious: '',
		systemBuildPrevious: '',
		reapplyPending: false,
		lastTest: null,
		previousTest: null,
		diskSpeed: null,
		testPending: false,
		lastCheckedVersion: '',
		diagnosticLog: false
	};
};

BootTuner.prototype._loadState = function () {
	try {
		var d = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
		var s = this._defaultState();
		Object.keys(d || {}).forEach(function (k) { s[k] = d[k]; });
		return s;
	} catch (e) {
		return this._defaultState();
	}
};

BootTuner.prototype._saveState = function (state) {
	try {
		fs.mkdirSync(DATA_DIR, {recursive: true});
		var tmp = STATE_FILE + '.tmp-' + process.pid;
		fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
		fs.renameSync(tmp, STATE_FILE);
	} catch (e) {
		this.logger.error('BOOT-TUNER: state save failed: ' + e.message);
	}
};

BootTuner.prototype.onVolumioStart = function () {
	var self = this;
	try {
		fs.mkdirSync(DATA_DIR, {recursive: true});
		fs.mkdirSync(BACKUP_DIR, {recursive: true});
		var dst = path.join(DATA_DIR, 'config.json');
		if (!fs.existsSync(dst)) {
			fs.copyFileSync(path.join(__dirname, 'config.json'), dst);
		}
		if (!fs.existsSync(STATE_FILE)) self._saveState(self._defaultState());
	} catch (e) {
		self.logger.error('BOOT-TUNER: init failed: ' + e.message);
	}
	return libQ.resolve({});
};

// ---------- низкоуровневые помощники ----------

BootTuner.prototype._exec = function (cmd, args, opts) {
	var r = cp.spawnSync(cmd, args || [], Object.assign({
		encoding: 'utf8',
		timeout: 5000,
		maxBuffer: 16 * 1024 * 1024
	}, opts || {}));
	return {
		status: r.status,
		stdout: (r.stdout || '').trim(),
		stderr: (r.stderr || '').trim(),
		error: r.error || null
	};
};

BootTuner.prototype._run = function (cmd, args, opts) {
	return this._exec(cmd, args, opts).stdout;
};

BootTuner.prototype._sudo = function (args, opts) {
	return this._exec(SUDO, args, opts);
};

BootTuner.prototype._execAsync = function (cmd, args, opts) {
	var o = opts || {};
	return new Promise(function (resolve) {
		var child;
		var stdout = '';
		var stderr = '';
		var settled = false;
		var timer = null;
		function finish(status, error) {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			resolve({
				status: status,
				stdout: stdout.trim(),
				stderr: stderr.trim(),
				error: error || null
			});
		}
		try {
			child = cp.spawn(cmd, args || [], {stdio: ['pipe', 'pipe', 'pipe']});
		} catch (e) {
			finish(null, e);
			return;
		}
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', function (chunk) { stdout += chunk; });
		child.stderr.on('data', function (chunk) { stderr += chunk; });
		child.on('error', function (e) { finish(null, e); });
		child.on('close', function (code) { finish(code, null); });
		timer = setTimeout(function () {
			var e = new Error('timeout');
			e.code = 'ETIMEDOUT';
			try { child.kill('SIGTERM'); } catch (e2) {}
			finish(null, e);
		}, o.timeout || 5000);
		try {
			if (o.input !== undefined) child.stdin.end(String(o.input));
			else child.stdin.end();
		} catch (e) {
			finish(null, e);
		}
	});
};

BootTuner.prototype._sudoAsync = function (args, opts) {
	return this._execAsync(SUDO, args, opts);
};

BootTuner.prototype._unitState = function (unit) {
	var r = this._exec(SYSTEMCTL, ['is-enabled', unit]);
	if (r.stdout) return r.stdout.split(/\r?\n/)[0].trim();
	if (/not found|not-found|No such file/i.test(r.stderr)) return 'not-found';
	return 'unknown';
};

BootTuner.prototype._unitActive = function (unit) {
	var r = this._exec(SYSTEMCTL, ['is-active', unit]);
	return r.stdout.split(/\r?\n/)[0].trim() || 'unknown';
};

BootTuner.prototype._pluginEnabled = function (category, name) {
	try {
		var d = JSON.parse(fs.readFileSync(PLUGINS_FILE, 'utf8'));
		return !!(d && d[category] && d[category][name] &&
			d[category][name].enabled && d[category][name].enabled.value);
	} catch (e) {
		return null;
	}
};

BootTuner.prototype._detectTweaksSync = function () {
	var cmd = {};
	try { cmd = BT.detectCmdline(fs.readFileSync(CMDLINE, 'utf8')); } catch (e) {}
	var sambaFound = false;
	var sambaEnabled = false;
	SERVICE_GROUPS.samba.forEach(function (u) {
		var s = this._unitState(u);
		if (s !== 'not-found' && s !== 'unknown') sambaFound = true;
		if (s === 'enabled' || s === 'enabled-runtime') sambaEnabled = true;
	}, this);
	var btFound = false;
	var btEnabled = false;
	SERVICE_GROUPS.bluetooth.forEach(function (u) {
		var s = this._unitState(u);
		if (s !== 'not-found' && s !== 'unknown') btFound = true;
		if (s === 'enabled' || s === 'enabled-runtime') btEnabled = true;
	}, this);
	var myvol = fs.existsSync(MYVOLUMIO_DISABLED) && !fs.existsSync(MYVOLUMIO);
	var upnp = this._pluginEnabled(PLUGIN_GROUPS.upnp.category, PLUGIN_GROUPS.upnp.plugin);
	var upnpBrowser = this._pluginEnabled(PLUGIN_GROUPS.upnp_browser.category, PLUGIN_GROUPS.upnp_browser.plugin);
	var airplay = this._pluginEnabled(PLUGIN_GROUPS.airplay.category, PLUGIN_GROUPS.airplay.plugin);
	var wirelessPatched = false;
	try {
		var wirelessSource = fs.readFileSync(WIRELESS_JS, 'utf8');
		wirelessPatched = wirelessSource.indexOf('Short settle, then launch dhcpcd') !== -1 &&
			wirelessSource.indexOf('Using configured regdomain') !== -1 &&
			fs.existsSync(WIRELESS_DROPIN);
	} catch (e) {}
	return {
		bootdelay: !!cmd.bootdelay,
		splash: !!cmd.splash,
		plymouth: !!cmd.plymouth,
		samba: sambaFound && !sambaEnabled,
		myvolumio: myvol,
		upnp: upnp === false,
		upnp_browser: upnpBrowser === false,
		airplay: airplay === false,
		bluetooth: btFound && !btEnabled,
		wireless: wirelessPatched
	};
};

BootTuner.prototype._desiredState = function (state) {
	if (!state.desired || typeof state.desired !== 'object') {
		state.desired = this._detectTweaksSync();
		this._saveState(state);
	} else {
		var actual = this._detectTweaksSync();
		var changed = false;
		Object.keys(actual).forEach(function (k) {
			if (state.desired[k] === undefined) {
				state.desired[k] = actual[k];
				changed = true;
			}
		});
		if (changed) this._saveState(state);
	}
	return state.desired;
};

BootTuner.prototype._networkInfo = function () {
	var out = {dhcp: true, ip: '', netmask: '', gateway: '', saved: []};
	try {
		var d = JSON.parse(fs.readFileSync(NETWORK_CONFIG, 'utf8'));
		function v(key, def) {
			return d[key] && d[key].value !== undefined ? d[key].value : def;
		}
		out.dhcp = v('wirelessdhcp', true);
		out.ip = v('wirelessip', '');
		out.netmask = v('wirelessnetmask', '');
		out.gateway = v('wirelessgateway', '');
		var arr = d.wirelessNetworksSSID && d.wirelessNetworksSSID.value;
		if (Array.isArray(arr)) {
			arr.forEach(function (x) {
				var s = x && typeof x === 'object' ? x.value : x;
				if (s) out.saved.push(String(s));
			});
		}
	} catch (e) {}
	return out;
};

BootTuner.prototype._currentSsid = function () {
	try {
		var link = this._sudo(['/sbin/iw', 'dev', 'wlan0', 'link']).stdout;
		var m = link.match(/SSID: (.+)/);
		return m ? m[1].trim() : '';
	} catch (e) {
		return '';
	}
};

BootTuner.prototype._netPlugin = function (method, data) {
	return this.commandRouter.executeOnPlugin('system_controller', 'network', method, data);
};

BootTuner.prototype._saveNetworkAsync = async function (data) {
	var self = this;
	var net = self._networkInfo();
	var useStatic = !!(data && data.use_static);
	var ip = String(data && data.static_ip || net.ip || '').trim();
	var mask = String(data && data.static_netmask || net.netmask || '').trim();
	var gw = String(data && data.static_gateway || net.gateway || '').trim();
	if (useStatic) {
		if (!BT.isValidIPv4(ip) || !BT.isValidIPv4(mask) || !BT.isValidIPv4(gw)) {
			self._toast('error', 'Проверьте IP, маску и шлюз.');
			return {};
		}
	}
	var toasts = self._toastReporter();
	try {
		await toasts('Применяю сетевые настройки. Соединение может на несколько секунд прерваться.');
		await Promise.resolve(self._netPlugin('saveWirelessNet', {
			wireless_enabled: true,
			wireless_dhcp: !useStatic,
			wireless_static_ip: ip,
			wireless_static_netmask: mask,
			wireless_static_gateway: gw,
			confirm: true
		}));
		await toasts.final('success', 'Сеть обновлена.');
		self._pushUIConfig();
	} catch (e) {
		self.logger.error('BOOT-TUNER: saveNetwork: ' + e.message);
		await toasts.final('error', 'Ошибка сети: ' + e.message);
	}
	return {};
};

BootTuner.prototype._removeOtherNetworksAsync = async function () {
	var self = this;
	var currentSsid = self._currentSsid();
	if (!currentSsid) {
		self._toast('warning', 'Текущая Wi-Fi сеть не определена.');
		return {};
	}
	var others = self._networkInfo().saved.filter(function (s) { return s && s !== currentSsid; });
	if (!others.length) {
		self._toast('success', 'Других сохранённых сетей нет — осталась только ' + currentSsid + '.');
		return {};
	}
	var removed = 0;
	for (var i = 0; i < others.length; i++) {
		try {
			await Promise.resolve(self._netPlugin('forgetWirelessNetwork', {ssid: others[i]}));
			removed++;
		} catch (e) {
			self.logger.warn('BOOT-TUNER: forget ' + others[i] + ': ' + e.message);
		}
	}
	self._toast(removed ? 'success' : 'warning',
		removed ? 'Удалено других сетей: ' + removed + '. Осталась ' + currentSsid + '.' : 'Не удалось удалить другие сети.');
	self._pushUIConfig();
	return {};
};

BootTuner.prototype._usbMount = function () {
	try {
		var lines = fs.readFileSync('/proc/mounts', 'utf8').split(/\r?\n/);
		for (var i = 0; i < lines.length; i++) {
			var parts = lines[i].split(/\s+/);
			if (parts.length < 3) continue;
			var source = parts[0];
			var target = parts[1].replace(/\\040/g, ' ');
			if (/^\/dev\/sd/.test(source) && /^\/media\//.test(target)) return target;
		}
	} catch (e) {}
	return '';
};

BootTuner.prototype._sdMode = function () {
	try {
		var out = this._run('/usr/bin/dmesg', [], {timeout: 5000, maxBuffer: 4 * 1024 * 1024});
		var m = out.match(/mmc0: new ([^\n]+)/);
		return m ? m[1].replace(/ card at.*$/, '').trim() : '';
	} catch (e) {
		return '';
	}
};

BootTuner.prototype._usbLinkSpeed = function (target) {
	try {
		var source = '';
		var lines = fs.readFileSync('/proc/mounts', 'utf8').split(/\r?\n/);
		for (var i = 0; i < lines.length; i++) {
			var parts = lines[i].split(/\s+/);
			if (parts.length >= 2 && parts[1].replace(/\\040/g, ' ') === target) { source = parts[0]; break; }
		}
		if (!/^\/dev\/sd/.test(source)) return null;
		var base = path.basename(source).replace(/p?\d+$/, '');
		var dir = fs.realpathSync('/sys/block/' + base);
		for (var n = 0; n < 12; n++) {
			var f = path.join(dir, 'speed');
			if (fs.existsSync(f)) {
				var v = parseFloat(fs.readFileSync(f, 'utf8'));
				return isFinite(v) ? v : null;
			}
			var parent = path.dirname(dir);
			if (parent === dir) break;
			dir = parent;
		}
	} catch (e) {}
	return null;
};

BootTuner.prototype._benchDisk = function (target) {
	var self = this;
	var file = target.replace(/\/+$/, '') + '/.boot-tuner-speed-test';
	var result = {target: target, write: null, read: null, error: null};
	try {
		self._sudo(['/bin/rm', '-f', file], {timeout: 10000});
		var w = self._sudo(['/bin/dd', 'if=/dev/zero', 'of=' + file, 'bs=1M', 'count=16', 'conv=fdatasync'], {timeout: 120000});
		result.write = BT.parseDdSpeed((w.stderr || '') + ' ' + (w.stdout || ''));
		if (w.status !== 0) {
			result.error = (w.stderr || 'dd write failed').split(/\r?\n/)[0];
			self._sudo(['/bin/rm', '-f', file], {timeout: 10000});
			return result;
		}
		self._run('/bin/sync');
		self._sudo(['/usr/bin/tee', '/proc/sys/vm/drop_caches'], {input: '3\n', timeout: 10000});
		var r = self._sudo(['/bin/dd', 'if=' + file, 'of=/dev/null', 'bs=1M'], {timeout: 120000});
		result.read = BT.parseDdSpeed((r.stderr || '') + ' ' + (r.stdout || ''));
		if (r.status !== 0) result.error = (r.stderr || 'dd read failed').split(/\r?\n/)[0];
	} catch (e) {
		result.error = e.message;
	}
	self._sudo(['/bin/rm', '-f', file], {timeout: 10000});
	return result;
};

BootTuner.prototype._benchmarkDisksAsync = async function () {
	var self = this;
	if (self._busy) { self._toast('warning', 'Дождитесь завершения текущей операции.'); return {}; }
	self._busy = true;
	try {
		self._toast('info', 'Проверяю скорость дисков: около 10–20 секунд. Лучше не во время воспроизведения.');
		var result = {at: new Date().toISOString(), sd: null, usb: null};
		result.sd = self._benchDisk('/data');
		result.sd.mode = self._sdMode();
		var usb = self._usbMount();
		if (usb) {
			result.usb = self._benchDisk(usb);
			result.usb.linkSpeed = self._usbLinkSpeed(usb);
		}
		var state = self._loadState();
		state.diskSpeed = result;
		self._saveState(state);
		self._toast('success', 'Скорость дисков измерена.');
		self._pushUIConfig();
	} catch (e) {
		self.logger.error('BOOT-TUNER: benchmarkDisks: ' + e.message);
		self._toast('error', 'Ошибка проверки дисков: ' + e.message);
	} finally {
		self._busy = false;
	}
	return {};
};

BootTuner.prototype._osRelease = function () {
	try {
		return BT.parseOsRelease(fs.readFileSync('/etc/os-release', 'utf8'));
	} catch (e) {
		return {};
	}
};

BootTuner.prototype._versionString = function (r) {
	var v = (r.VOLUMIO_VERSION || '?') + (r.VOLUMIO_BUILD_VERSION ? ' (' + r.VOLUMIO_BUILD_VERSION.slice(0, 10) + ')' : '');
	return v;
};

// ---------- метрики ----------

BootTuner.prototype._journalMetric = function (log, re) {
	var m = String(log || '').match(re);
	return m ? parseFloat(m[1]) : null;
};

BootTuner.prototype._collectMetricsSync = function () {
	var m = {
		at: new Date().toISOString(),
		hostname: os.hostname(),
		kernel: os.release(),
		uptime: os.uptime(),
		totalmem: os.totalmem(),
		freemem: os.freemem(),
		loadavg: os.loadavg(),
		device: {},
		services: {},
		network: {},
		disk: null,
		tweaks: {}
	};
	try { m.device.model = fs.readFileSync('/proc/device-tree/model', 'utf8').replace(/\0/g, '').trim(); } catch (e) {}
	var rel = this._osRelease();
	m.volumioVersion = rel.VOLUMIO_VERSION || '';
	m.volumioBuild = rel.VOLUMIO_BUILD_VERSION || '';
	m.volumioHardware = rel.VOLUMIO_HARDWARE || '';
	m.osPretty = rel.PRETTY_NAME || '';
	m.services.volumio = this._unitActive('volumio.service');
	m.services.mpd = this._unitActive('mpd.service');
	m.services.wireless = this._unitActive('wireless.service');
	m.services.onboarding = this._unitActive('volumio5-onboarding.service');
	m.services.samba = this._unitActive('smbd.service');
	m.services.upmpdcli = this._unitActive('upmpdcli.service');
	m.services.shairport = this._unitActive('shairport-sync.service');
	m.services.bluealsa = this._unitActive('bluealsa.service');
	m.tweaks = this._detectTweaksSync();
	var wifiIp = this._run('/bin/ip', ['-4', '-o', 'addr', 'show', 'wlan0']);
	var ethIp = this._run('/bin/ip', ['-4', '-o', 'addr', 'show', 'eth0']);
	var wm = wifiIp.match(/inet (\d+\.\d+\.\d+\.\d+)/);
	var em = ethIp.match(/inet (\d+\.\d+\.\d+\.\d+)/);
	m.network.wlanIp = wm ? wm[1] : '';
	m.network.ethIp = em ? em[1] : '';
	var link = this._sudo(['/sbin/iw', 'dev', 'wlan0', 'link'], {timeout: 5000}).stdout;
	var lm = link.match(/Connected to ([0-9a-f:]+)/i);
	var sm = link.match(/SSID: (.+)/);
	var fm = link.match(/freq: (\d+)/);
	m.network.bssid = lm ? lm[1] : '';
	m.network.ssid = sm ? sm[1].trim() : '';
	m.network.freq = fm ? parseInt(fm[1], 10) : null;
	var sa = this._run('/bin/systemd-analyze');
	var sma = sa.match(/Startup finished in ([0-9.]+)s \(kernel\) \+ ([0-9.]+)s \(userspace\) = ([0-9.]+)s/);
	if (sma) {
		m.boot = {kernel: parseFloat(sma[1]), userspace: parseFloat(sma[2]), total: parseFloat(sma[3])};
	}
	var tm = sa.match(/graphical\.target reached after ([0-9.]+)s in userspace/);
	m.boot = m.boot || {};
	m.boot.target = tm ? parseFloat(tm[1]) : null;
	m.wireless = this._activeEnter('wireless.service');
	m.volumio = this._activeEnter('volumio.service');
	m.mpd = this._activeEnter('mpd.service');
	var log = this._run('/bin/journalctl', ['-b', '--no-pager', '-o', 'short-monotonic'], {timeout: 8000, maxBuffer: 16 * 1024 * 1024});
	m.zvuk = this._journalMetric(log, /\[\s*([\d.]+)\].*ZVUK: plugin starting/);
	m.mpdReady = this._journalMetric(log, /\[\s*([\d.]+)\].*MPD running with PID/);
	m.wirelessReady = this._journalMetric(log, /\[\s*([\d.]+)\].*Notified systemd about wireless ready/);
	m.discovery = this._journalMetric(log, /\[\s*([\d.]+)\].*service successfully established.*component=discovery\/localnet/);
	m.playable = BT.playableTime(m);
	m.plugins = this._listerPlugins();
	try {
		if (fs.existsSync('/media/Samsung_T5_RAV')) {
			var st = fs.statfsSync('/media/Samsung_T5_RAV');
			m.disk = {
				total: st.blocks * st.bsize,
				free: st.bavail * st.bsize
			};
		}
	} catch (e) {}
	var temp = this._run('/usr/bin/vcgencmd', ['measure_temp']);
	var tmatch = temp.match(/temp=([0-9.]+)/);
	m.temperature = tmatch ? parseFloat(tmatch[1]) : null;
	return m;
};

BootTuner.prototype._activeEnter = function (unit) {
	var s = this._run(SYSTEMCTL, ['show', '-p', 'ActiveEnterTimestampMonotonic', '--value', unit]);
	var n = parseFloat(s);
	return isFinite(n) && n > 0 ? n / 1000000 : null;
};

BootTuner.prototype._listerPlugins = function () {
	var out = [];
	try {
		fs.readdirSync('/data/plugins').forEach(function (cat) {
			var cpth = path.join('/data/plugins', cat);
			if (!fs.statSync(cpth).isDirectory()) return;
			fs.readdirSync(cpth).forEach(function (name) {
				try {
					var p = JSON.parse(fs.readFileSync(path.join(cpth, name, 'package.json'), 'utf8'));
					out.push({category: cat, name: name, version: p.version || ''});
				} catch (e) {}
			});
		});
	} catch (e) {}
	return out;
};

BootTuner.prototype._hasZvuk = function () {
	return (this._listerPlugins() || []).some(function (p) {
		return p && (p.name === 'sberzvuk' || p.name === 'zvuk');
	});
};

BootTuner.prototype._testContext = function (m) {
	if (!m) return '';
	var enabled = TOGGLES.filter(function (t) {
		return !!(m.tweaks && m.tweaks[t.id]);
	}).length;
	var plugin = (m.plugins || []).filter(function (p) { return p && p.name === 'boot-tuner'; })[0];
	return 'Твики: ' + enabled + ' из ' + TOGGLES.length +
		(enabled === 0 ? ' (заводские настройки)' : '') +
		(plugin && plugin.version ? ' · плагин ' + plugin.version : '');
};

BootTuner.prototype._testReady = function () {
	if (this._unitActive('mpd.service') !== 'active') return false;
	if (this._unitActive('volumio.service') !== 'active') return false;
	// Ждём local discovery, но не бесконечно: через 90 секунд после старта
	// плагина собираем то, что есть.
	if (this._testAttempts >= 18) return true;
	var log = this._run('/bin/journalctl', ['-b', '--no-pager', '-o', 'short-monotonic'], {timeout: 5000});
	return /service successfully established.*component=discovery\/localnet/.test(log);
};

BootTuner.prototype._finishTest = function (state, notify) {
	if (!state.testPending) return;
	var m = this._collectMetricsSync();
	state.previousTest = state.lastTest;
	state.lastTest = m;
	state.testPending = false;
	this._saveState(state);
	if (notify !== false) {
		var ready = BT.playableTime(m);
		this._toast('success', 'Тест завершён. Готово к воспроизведению: ' +
			(ready !== null ? this._fmtSec(ready) : 'не определено'));
		this._pushUIConfig();
	}
};

BootTuner.prototype._toast = function (type, message) {
	try { this.commandRouter.pushToastMessage(type, 'Тюнер загрузки', message); } catch (e) {}
};

BootTuner.prototype._sleep = function (ms) {
	return new Promise(function (resolve) { setTimeout(resolve, ms); });
};

// Возвращает функцию start(message) и start.final(type, message).
// Между стартом и итогом выдерживается TOAST_GAP_MS, а после каждого тоста
// событийный цикл освобождается, чтобы WebSocket успел отправить его в UI.
BootTuner.prototype._toastReporter = function () {
	var self = this;
	return BT.makeToastReporter({
		gapMs: TOAST_GAP_MS,
		flushMs: TOAST_FLUSH_MS,
		emit: function (type, message) { self._toast(type, message); },
		sleep: this._sleep.bind(this)
	});
};

BootTuner.prototype._pushUIConfig = function () {
	var self = this;
	try {
		self.getUIConfig().then(function (conf) {
			self.commandRouter.broadcastMessage('pushUiConfig', conf);
		}).fail(function () {});
	} catch (e) {}
};

// ---------- выполнение твиков ----------

BootTuner.prototype._backup = function (src, name) {
	try {
		var dst = path.join(BACKUP_DIR, name);
		if (!fs.existsSync(dst) && fs.existsSync(src)) fs.copyFileSync(src, dst);
	} catch (e) {}
};

BootTuner.prototype._patchPluginStorePopup = function (enabled) {
	var self = this;
	try {
		if (!fs.existsSync(WS_INDEX)) return;
		var s = fs.readFileSync(WS_INDEX, 'utf8');
		if (enabled) {
			if (s.indexOf(WS_MARKER) !== -1) return;
			if (!fs.existsSync(WS_BACKUP)) self._backup(WS_INDEX, 'websocket.index.js.orig');
			var start = s.indexOf("connWebSocket.on('getAvailablePlugins'");
			if (start < 0) throw new Error('getAvailablePlugins handler not found');
			var end = s.indexOf("connWebSocket.on('getPluginDetails'", start);
			if (end < 0) end = s.length;
			var block = s.slice(start, end);
			var needle = "selfConnWebSocket.emit('openModal', modalContent);";
			if (block.indexOf(needle) === -1) throw new Error('plugin store login modal emit not found');
			block = block.replace(needle, "selfConnWebSocket.emit('pushAvailablePlugins', {'categories': []}); " + WS_MARKER);
			s = s.slice(0, start) + block + s.slice(end);
			self._writeRootFile(WS_INDEX, s);
			self.logger.info('BOOT-TUNER: plugin store login prompt suppressed');
		} else if (s.indexOf(WS_MARKER) !== -1) {
			if (fs.existsSync(WS_BACKUP)) {
				var orig = fs.readFileSync(WS_BACKUP, 'utf8');
				if (orig.indexOf(WS_MARKER) === -1) {
					self._writeRootFile(WS_INDEX, orig);
					self.logger.info('BOOT-TUNER: plugin store login prompt restored');
					return;
				}
			}
			var reversed = s.replace("selfConnWebSocket.emit('pushAvailablePlugins', {'categories': []}); " + WS_MARKER,
				"selfConnWebSocket.emit('openModal', modalContent);");
			self._writeRootFile(WS_INDEX, reversed);
			self.logger.info('BOOT-TUNER: plugin store login prompt restored');
		}
	} catch (e) {
		self.logger.error('BOOT-TUNER: plugin store popup patch: ' + e.message);
		throw e;
	}
};

BootTuner.prototype._patchMyVolumioAuthUI = function (enabled) {
	var self = this;
	var patchedFiles = 0;
	var appFiles = 0;
	var alreadyPatched = 0;
	var candidates = 0;
	try {
		UI_APP_DIRS.forEach(function (dir) {
			var names = [];
			try {
				names = fs.readdirSync(dir).filter(function (n) { return /^app-.*\.js$/.test(n); });
			} catch (e) { return; }
			names.forEach(function (name) {
				var file = path.join(dir, name);
				try {
					var s = fs.readFileSync(file, 'utf8');
					var isPatched = s.indexOf(UI_MARKER) !== -1;
					appFiles++;
					if (isPatched) alreadyPatched++;
					if (enabled) {
						if (isPatched) return;
						if (s.indexOf(UI_AUTH_INIT_ORIG) === -1 && s.indexOf(UI_ERROR_MODAL_ORIG) === -1) return;
						candidates++;
						var label = path.basename(path.dirname(dir));
						self._backup(file, 'myvolumio-ui-' + label + '-' + name + '.orig');
						s = s.replace(UI_AUTH_INIT_ORIG, UI_AUTH_INIT_PATCHED)
							.replace(UI_ERROR_MODAL_ORIG, UI_ERROR_MODAL_PATCHED);
						if (s.indexOf(UI_MARKER) === -1) s = UI_MARKER + '\n' + s;
						self._writeRootFile(file, s);
						patchedFiles++;
					} else if (isPatched) {
						s = s.replace(UI_MARKER + '\n', '')
							.replace(UI_AUTH_INIT_PATCHED, UI_AUTH_INIT_ORIG)
							.replace(UI_ERROR_MODAL_PATCHED, UI_ERROR_MODAL_ORIG);
						self._writeRootFile(file, s);
						patchedFiles++;
					}
				} catch (e) {
					self.logger.error('BOOT-TUNER: MyVolumio UI patch ' + file + ': ' + e.message);
				}
			});
		});
		if (enabled && appFiles > 0 && candidates === 0 && alreadyPatched === 0) {
			throw new Error('не найдены ожидаемые файлы MyVolumio в web-интерфейсе (возможно, другая версия Volumio)');
		}
		if (enabled && candidates > 0 && patchedFiles === 0) {
			throw new Error('не удалось изменить файлы web-интерфейса MyVolumio');
		}
		if (patchedFiles) self.logger.info('BOOT-TUNER: MyVolumio UI auth ' + (enabled ? 'disabled' : 'restored') + ' (' + patchedFiles + ' файлов)');
	} catch (e) {
		self.logger.error('BOOT-TUNER: MyVolumio UI patch: ' + e.message);
		throw e;
	}
};

BootTuner.prototype._applyWirelessPatch = function (enabled) {
	var self = this;
	var origAsset = path.join(__dirname, 'assets', 'wireless.orig.4.262.js');
	var patchedAsset = path.join(__dirname, 'assets', 'wireless.patched.4.262.js');
	var backup = path.join(BACKUP_DIR, 'wireless.js.orig');
	var current = fs.readFileSync(WIRELESS_JS, 'utf8');
	var patched = current.indexOf('Short settle, then launch dhcpcd') !== -1 &&
		current.indexOf('Using configured regdomain') !== -1;
	if (enabled) {
		if (!patched) {
			if (!fs.existsSync(origAsset) || !fs.existsSync(patchedAsset)) {
				throw new Error('нет файлов патча wireless.js');
			}
			if (current !== fs.readFileSync(origAsset, 'utf8')) {
				throw new Error('wireless.js не совпадает с ожидаемым оригиналом');
			}
			self._backup(WIRELESS_JS, 'wireless.js.orig');
			self._writeRootFile(WIRELESS_JS, fs.readFileSync(patchedAsset, 'utf8'));
			self.logger.info('BOOT-TUNER: wireless.js patched');
		}
		var mk = self._sudo(['/bin/mkdir', '-p', WIRELESS_DROPIN_DIR], {timeout: 10000});
		if (mk.status !== 0) throw new Error(mk.stderr || 'mkdir wireless drop-in');
		self._writeRootFile(WIRELESS_DROPIN, WIRELESS_DROPIN_TEXT);
		self._sudo([SYSTEMCTL, 'daemon-reload'], {timeout: 20000});
	} else {
		if (patched) {
			if (!fs.existsSync(backup)) {
				if (fs.existsSync(origAsset)) {
					fs.copyFileSync(origAsset, backup);
				} else {
					throw new Error('нет резервной копии wireless.js');
				}
			}
			self._writeRootFile(WIRELESS_JS, fs.readFileSync(backup, 'utf8'));
			self.logger.info('BOOT-TUNER: wireless.js restored');
		}
		if (fs.existsSync(WIRELESS_DROPIN)) {
			self._sudo(['/bin/rm', '-f', WIRELESS_DROPIN], {timeout: 10000});
		}
		self._sudo([SYSTEMCTL, 'daemon-reload'], {timeout: 20000});
	}
};

BootTuner.prototype._writeRootFile = function (file, text) {
	var r = this._sudo(['/usr/bin/tee', file], {input: text, timeout: 10000});
	if (r.status !== 0) throw new Error(r.stderr || ('tee failed for ' + file));
};

BootTuner.prototype._applyDesired = async function (desired, state) {
	var self = this;
	var errors = [];
	var actual = self._detectTweaksSync();

	// cmdline: bootdelay + splash + plymouth
	try {
		var old = fs.readFileSync(CMDLINE, 'utf8');
		var next = BT.applyCmdline(old, desired);
		if (next !== old) {
			self._backup(CMDLINE, 'cmdline.txt');
			self._writeRootFile(CMDLINE, next);
		}
	} catch (e) { errors.push('cmdline: ' + e.message); }

	// wireless.js + regdomain drop-in
	try {
		self._applyWirelessPatch(!!desired.wireless);
	} catch (e) { errors.push('wireless: ' + e.message); }

	// Samba
	if (desired.samba !== actual.samba) {
		try {
			for (var i = 0; i < SERVICE_GROUPS.samba.length; i++) {
				var u = SERVICE_GROUPS.samba[i];
				if (self._unitState(u) === 'not-found') continue;
				var r = await self._sudoAsync(
					[SYSTEMCTL, desired.samba ? 'disable' : 'enable', '--now', u],
					{timeout: 20000});
				if (r.status !== 0) throw new Error(r.stderr || u);
			}
		} catch (e) { errors.push('samba: ' + e.message); }
	}

	// MyVolumio plugin manager
	try {
		if (desired.myvolumio) {
			if (!actual.myvolumio && fs.existsSync(MYVOLUMIO) && !fs.existsSync(MYVOLUMIO_DISABLED)) {
				var r1 = self._sudo(['/bin/mv', MYVOLUMIO, MYVOLUMIO_DISABLED]);
				if (r1.status !== 0) throw new Error(r1.stderr);
			}
			self._patchPluginStorePopup(true);
			self._patchMyVolumioAuthUI(true);
		} else {
			if (actual.myvolumio && fs.existsSync(MYVOLUMIO_DISABLED) && !fs.existsSync(MYVOLUMIO)) {
				var r2 = self._sudo(['/bin/mv', MYVOLUMIO_DISABLED, MYVOLUMIO]);
				if (r2.status !== 0) throw new Error(r2.stderr);
			}
			self._patchPluginStorePopup(false);
			self._patchMyVolumioAuthUI(false);
		}
	} catch (e) { errors.push('myvolumio: ' + e.message); }

	// Plugins + associated services
	for (var key of Object.keys(PLUGIN_GROUPS)) {
		var g = PLUGIN_GROUPS[key];
		var wantDisabled = !!desired[key];
		var pluginEnabled = self._pluginEnabled(g.category, g.plugin);
		if (pluginEnabled === null) pluginEnabled = true;
		var serviceState = g.service ? self._unitState(g.service) : 'not-found';
		var serviceExists = !!g.service && serviceState !== 'not-found' && serviceState !== 'unknown';
		var serviceActive = !!g.service && self._unitActive(g.service) === 'active';
		var serviceToggleable = !!g.service && (serviceState === 'enabled' ||
			serviceState === 'disabled' || serviceState === 'enabled-runtime' ||
			serviceState === 'disabled-runtime');
		var serviceNeedsEnable = serviceToggleable && serviceState !== 'enabled' &&
			serviceState !== 'enabled-runtime';
		var needApply = wantDisabled
			? (pluginEnabled || (serviceExists && (serviceActive || serviceToggleable)))
			: (!pluginEnabled || (serviceExists && (!serviceActive || serviceNeedsEnable)));
		if (!needApply) continue;
		try {
			if (serviceExists) {
				var action = wantDisabled
					? (serviceToggleable ? 'disable' : 'stop')
					: (serviceToggleable ? 'enable' : 'start');
				var svcArgs = serviceToggleable
					? [SYSTEMCTL, action, '--now', g.service]
					: [SYSTEMCTL, action, g.service];
				var sr = await self._sudoAsync(svcArgs, {timeout: 20000});
				if (sr.status !== 0) throw new Error(sr.stderr || g.service);
			}
			var fn = wantDisabled ? self.commandRouter.disablePlugin : self.commandRouter.enablePlugin;
			if (typeof fn === 'function') {
				await Promise.resolve(fn.call(self.commandRouter, {category: g.category, plugin: g.plugin}));
			}
		} catch (e) { errors.push(key + ': ' + e.message); }
	}

	// Bluetooth
	if (desired.bluetooth !== actual.bluetooth) {
		try {
			for (var i = 0; i < SERVICE_GROUPS.bluetooth.length; i++) {
				var u = SERVICE_GROUPS.bluetooth[i];
				if (self._unitState(u) === 'not-found') continue;
				var r = await self._sudoAsync(
					[SYSTEMCTL, desired.bluetooth ? 'disable' : 'enable', '--now', u],
					{timeout: 20000});
				if (r.status !== 0) throw new Error(r.stderr || u);
			}
			// Best-effort: погасить/поднять адаптер. Ошибки не критичны.
			await self._sudoAsync(
				['/usr/bin/bluetoothctl', 'power', desired.bluetooth ? 'off' : 'on'],
				{timeout: 10000});
		} catch (e) { errors.push('bluetooth: ' + e.message); }
	}

	if (errors.length) self.logger.error('BOOT-TUNER: apply errors: ' + errors.join('; '));
	return errors;
};

// ---------- пользовательские действия ----------

BootTuner.prototype._saveTogglesAsync = async function (data) {
	var self = this;
	if (self._busy) { self._toast('warning', 'Дождитесь завершения текущей операции.'); return {}; }
	self._busy = true;
	var toasts = self._toastReporter();
	try {
		var state = self._loadState();
		var desired = self._desiredState(state);
		var before = self._detectTweaksSync();
		TOGGLES.forEach(function (t) {
			if (data && data[t.id] !== undefined) {
				desired[t.id] = (data[t.id] === true || data[t.id] === 'true' || data[t.id] === 1 || data[t.id] === '1');
			}
		});
		state.desired = desired;
		var changed = TOGGLES.filter(function (t) { return before[t.id] !== desired[t.id]; }).map(function (t) { return t.id; });
		if (changed.length) await toasts('Применяю изменения...');
		var errors = await self._applyDesired(desired, state);
		self._saveState(state);
		var action = BT.decideAction(changed);
		if (errors.length) {
			await toasts.final('warning', 'Применено с ошибками: ' + errors.join('; ') + '. Перезагрузка/перезапуск не выполнялись.');
		} else if (!changed.length) {
			await toasts.final('success', 'Изменений нет — перезагрузка не требуется.');
		} else if (action === 'reboot') {
			await toasts.final('success', 'Применено. Перезагрузка через 5 секунд...');
			setTimeout(function () { self._sudo(['/sbin/reboot']); }, 5000);
		} else if (action === 'restart') {
			await toasts.final('success', 'Применено. Перезапуск Volumio через 5 секунд...');
			setTimeout(function () { self._sudo([SYSTEMCTL, 'restart', 'volumio.service']); }, 5000);
		} else {
			await toasts.final('success', 'Применено — перезагрузка не требуется.');
		}
		self._pushUIConfig();
	} catch (e) {
		self.logger.error('BOOT-TUNER: saveToggles: ' + e.message);
		await toasts.final('error', 'Ошибка применения: ' + e.message);
	} finally {
		self._busy = false;
	}
	return {};
};

BootTuner.prototype._saveReapplyAsync = async function (data) {
	var self = this;
	var state = self._loadState();
	state.autoReapply = !!(data && (data.auto_reapply === true || data.auto_reapply === 'true'));
	self._saveState(state);
	self._toast('success', state.autoReapply ? 'Автоповтор после обновления включён.' : 'Автоповтор после обновления выключен.');
	self._pushUIConfig();
	return {};
};

BootTuner.prototype._saveDiagnosticsAsync = async function (data) {
	var self = this;
	var state = self._loadState();
	var enabled = !!(data && DiagnosticLog.truthy(data.diagnostic_log));
	state.diagnosticLog = enabled;
	self._saveState(state);
	var cleared = true;
	if (self._diagnostics) {
		cleared = self._diagnostics.setEnabled(enabled);
	}
	if (enabled) {
		self._toast('success', 'Общий журнал ошибок включён.');
	} else if (cleared === false) {
		self._toast('warning', 'Журнал ошибок выключен, но очистить его файлы не удалось.');
	} else {
		self._toast('success', 'Журнал ошибок выключен и очищен.');
	}
	self._pushUIConfig();
	return {};
};

BootTuner.prototype._reapplyTogglesAsync = async function () {
	var self = this;
	if (self._busy) { self._toast('warning', 'Дождитесь завершения текущей операции.'); return {}; }
	self._busy = true;
	var toasts = self._toastReporter();
	try {
		var state = self._loadState();
		var desired = self._desiredState(state);
		await toasts('Применяю твики заново...');
		var errors = await self._applyDesired(desired, state);
		var rel = self._osRelease();
		state.systemVersionPrevious = state.systemVersion;
		state.systemBuildPrevious = state.systemBuild;
		state.systemVersion = rel.VOLUMIO_VERSION || '';
		state.systemBuild = rel.VOLUMIO_BUILD_VERSION || '';
		state.reapplyPending = false;
		self._saveState(state);
		await toasts.final(errors.length ? 'warning' : 'success',
			errors.length ? 'Повтор с ошибками: ' + errors.join('; ') : 'Твики применены заново. Если менялся cmdline — нужна перезагрузка.');
		self._pushUIConfig();
	} catch (e) {
		self.logger.error('BOOT-TUNER: reapplyToggles: ' + e.message);
		await toasts.final('error', 'Ошибка повтора: ' + e.message);
	} finally {
		self._busy = false;
	}
	return {};
};

BootTuner.prototype._testBootAsync = async function () {
	var self = this;
	if (self._busy) { self._toast('warning', 'Дождитесь завершения текущей операции.'); return {}; }
	if (self._testTimer) { self._toast('warning', 'Тест уже выполняется.'); return {}; }
	var state = self._loadState();
	state.testPending = true;
	self._saveState(state);
	self._toast('info', 'Тест: перезагрузка через 3 секунды. После загрузки откройте настройки плагина.');
	setTimeout(function () {
		var r = self._sudo(['/sbin/reboot']);
		if (r.status !== 0) self.logger.error('BOOT-TUNER: reboot failed: ' + r.stderr);
	}, 3000);
	return {};
};

BootTuner.prototype._refreshDiagnosticsAsync = async function () {
	this._toast('success', 'Диагностика обновлена.');
	this._pushUIConfig();
	return {};
};

// ---------- фоновые задачи ----------

BootTuner.prototype._scheduleTestCollection = function () {
	var self = this;
	if (self._testTimer) return;
	self._testAttempts = 0;
	self._testTimer = setInterval(function () {
		self._testAttempts++;
		var state = self._loadState();
		if (!state.testPending) {
			clearInterval(self._testTimer);
			self._testTimer = null;
			return;
		}
		if (self._testReady()) {
			clearInterval(self._testTimer);
			self._testTimer = null;
			try { self._finishTest(state, true); } catch (e) {};
		}
	}, 5000);
}

BootTuner.prototype._onStart = async function () {
	var self = this;
	var state = self._loadState();
	self._desiredState(state);
	try {
		if (state.desired) {
			self._patchPluginStorePopup(!!state.desired.myvolumio);
			self._patchMyVolumioAuthUI(!!state.desired.myvolumio);
		}
	} catch (e) { self.logger.error('BOOT-TUNER: popup sync: ' + e.message); }
	var rel = self._osRelease();
	var version = rel.VOLUMIO_VERSION || '';
	var build = rel.VOLUMIO_BUILD_VERSION || '';
	if (!state.systemVersion) {
		state.systemVersion = version;
		state.systemBuild = build;
		self._saveState(state);
	} else if (version !== state.systemVersion || build !== state.systemBuild) {
		state.systemVersionPrevious = state.systemVersion;
		state.systemBuildPrevious = state.systemBuild;
		state.systemVersion = version;
		state.systemBuild = build;
		state.reapplyPending = true;
		self._saveState(state);
		self._toast('warning', 'Обнаружено обновление системы: твики требуют повторного применения.');
		if (state.autoReapply && !self._busy) {
			self._busy = true;
			try {
				var errors = await self._applyDesired(self._desiredState(state), state);
				if (!errors.length) state.reapplyPending = false;
				self._saveState(state);
				self._toast(errors.length ? 'warning' : 'success',
					errors.length ? 'Автоповтор с ошибками: ' + errors.join('; ') : 'Твики автоматически применены заново.');
			} catch (e) { self.logger.error('BOOT-TUNER: auto reapply: ' + e.message); }
			finally { self._busy = false; }
		}
	}
	if (state.testPending) self._scheduleTestCollection();
};

BootTuner.prototype.onStart = function () {
	var self = this;
	if (self._diagnostics) {
		try {
			self._diagnostics.setEnabled(!!self._loadState().diagnosticLog);
		} catch (e) {
			self.logger.error('BOOT-TUNER: diagnostics start: ' + (e && e.message ? e.message : e));
		}
	}
	if (self._updater) self._updater.startAutoCheck();
	self._onStart().catch(function (e) { self.logger.error('BOOT-TUNER: onStart: ' + e.message); });
	return libQ.resolve({});
};

BootTuner.prototype.onStop = function () {
	if (this._diagnostics) this._diagnostics.suspend();
	if (this._updater) this._updater.stopAutoCheck();
	if (this._testTimer) { clearInterval(this._testTimer); this._testTimer = null; }
	return libQ.resolve({});
};

// ---------- UI ----------

BootTuner.prototype._label = function (id, label, description) {
	return {id: id, element: 'label', type: 'label', label: label, description: description || ''};
};

BootTuner.prototype._button = function (id, label, method) {
	return {
		id: id, element: 'button', type: 'button', label: label,
		onClick: {type: 'plugin', endpoint: ENDPOINT, method: method}
	};
};

BootTuner.prototype._fmtSec = function (v) {
	return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(1).replace('.', ',') + ' с';
};

BootTuner.prototype._fmtBytes = function (b) {
	if (!b) return '—';
	return (b / 1024 / 1024 / 1024).toFixed(1) + ' ГБ';
};

BootTuner.prototype._diagnosticsLabels = function (m) {
	var out = [];
	out.push(this._label('diag_device', 'Устройство',
		(m.device.model || 'Raspberry Pi') + ' · ' + m.hostname + ' · ' + m.kernel +
		' · Volumio ' + (m.volumioVersion || '?') +
		(m.volumioBuild ? ' (' + m.volumioBuild.slice(0, 10) + ')' : '')));
	out.push(this._label('diag_network', 'Сеть',
		'wlan0 ' + (m.network.wlanIp || '—') + ' · ' + (m.network.ssid || '—') +
		(m.network.freq ? ' · ' + m.network.freq + ' МГц' : '') +
		(m.network.bssid ? ' · ' + m.network.bssid : '') +
		' · eth0 ' + (m.network.ethIp || '—')));
	out.push(this._label('diag_services', 'Сервисы',
		'Volumio ' + m.services.volumio + ' · MPD ' + m.services.mpd +
		' · wireless ' + m.services.wireless + ' · discovery ' + m.services.onboarding +
		' · Samba ' + m.services.samba + ' · UPnP ' + m.services.upmpdcli +
		' · AirPlay ' + m.services.shairport + ' · BlueALSA ' + m.services.bluealsa));
	out.push(this._label('diag_mem', 'Ресурсы',
		'CPU load ' + (m.loadavg && m.loadavg.length ? m.loadavg.map(function (x) { return x.toFixed(2); }).join('/') : '—') +
		' · RAM ' + this._fmtBytes(m.freemem) + ' свободно из ' + this._fmtBytes(m.totalmem) +
		' · T5 ' + (m.disk ? this._fmtBytes(m.disk.free) + ' свободно из ' + this._fmtBytes(m.disk.total) : '—') +
		' · temp ' + (m.temperature !== null && m.temperature !== undefined ? m.temperature + ' °C' : '—')));
	out.push(this._label('diag_tweaks', 'Ускорения',
		TOGGLES.map(function (t) { return t.label + ': ' + (m.tweaks[t.id] ? 'вкл' : 'выкл'); }).join(' · ')));
	return out;
};

BootTuner.prototype._testLines = function (m, prev) {
	var lines = [];
	if (!m) return ['Тест ещё не выполнялся.'];
	lines.push('Время: ' + (m.at ? new Date(m.at).toLocaleString('ru-RU') : '—'));
	lines.push(this._testContext(m));
	lines.push('Готово к воспроизведению: ' + this._fmtSec(BT.playableTime(m)));
	lines.push('systemd: ' + this._fmtSec(m.boot && m.boot.total) + ' (kernel ' + this._fmtSec(m.boot && m.boot.kernel) +
		' + userspace ' + this._fmtSec(m.boot && m.boot.userspace) + '), target ' + this._fmtSec(m.boot && m.boot.target));
	lines.push('Wi-Fi сервис: ' + this._fmtSec(m.wireless) + ' · Volumio: ' + this._fmtSec(m.volumio) +
		' · MPD сервис: ' + this._fmtSec(m.mpd) + ' · MPD готов: ' + this._fmtSec(m.mpdReady));
	var zvuk = this._hasZvuk() && m.zvuk !== null && m.zvuk !== undefined;
	lines.push((zvuk ? 'Звук (SberZvuk): ' + this._fmtSec(m.zvuk) + ' · ' : '') +
		'local discovery: ' + this._fmtSec(m.discovery) +
		' · Wi-Fi готов: ' + this._fmtSec(m.wirelessReady));
	lines.push('Wi-Fi: ' + (m.network.ssid || '—') + ' · ' + (m.network.wlanIp || '—') +
		(m.network.freq ? ' · ' + m.network.freq + ' МГц' : '') +
		' · MPD ' + (m.services && m.services.mpd || '—'));
	if (prev) {
		var dTotal = (m.boot && m.boot.total && prev.boot && prev.boot.total) ? (m.boot.total - prev.boot.total) : null;
		var dMpd = (m.mpdReady && prev.mpdReady) ? (m.mpdReady - prev.mpdReady) : null;
		var dZvuk = (m.zvuk && prev.zvuk) ? (m.zvuk - prev.zvuk) : null;
		var parts = ['systemd ' + this._fmtDelta(dTotal), 'MPD ' + this._fmtDelta(dMpd)];
		if (zvuk) parts.push('Звук ' + this._fmtDelta(dZvuk));
		lines.push('Изменение к предыдущему: ' + parts.join(', '));
		lines.push('Предыдущий тест: ' + (prev.at ? new Date(prev.at).toLocaleString('ru-RU') : '—'));
	}
	return lines;
};

BootTuner.prototype._fmtDelta = function (d) {
	if (d === null || d === undefined || !isFinite(d)) return '—';
	var s = (d > 0 ? '+' : '') + d.toFixed(1).replace('.', ',') + ' с';
	return d < 0 ? s + ' (выигрыш ' + Math.abs(d).toFixed(1).replace('.', ',') + ' с)' : s;
};

BootTuner.prototype._buildUI = function (state, m) {
	var sections = [];
	var self = this;

	// Диагностика + тест
	var diagContent = [];
	diagContent.push(this._label('diag_intro', 'Тест загрузки',
		'Кнопка ниже перезагрузит устройство, а после загрузки соберёт замеры. Результаты появятся в этом же разделе после открытия настроек.'));
	diagContent.push(this._button('btn_test', 'Тест: перезагрузить и замерить', 'testBoot'));
	diagContent.push(this._button('btn_refresh', 'Обновить диагностику', 'refreshDiagnostics'));
	diagContent = diagContent.concat(this._diagnosticsLabels(m));
	if (state.testPending) {
		diagContent.push(this._label('test_pending', 'Тест выполняется',
			'Идёт сбор после перезагрузки. Откройте настройки ещё раз через 5–10 секунд.'));
	}
	sections.push({
		id: 'section_diag', element: 'section', label: 'Диагностика и тест', icon: 'fa-rocket',
		description: 'Текущие параметры системы и кнопка теста загрузки.',
		content: diagContent
	});

	sections.push({
		id: 'section_error_log', element: 'section', label: 'Журнал ошибок', icon: 'fa-file-text-o',
		description: 'Общий журнал ошибок и предупреждений всех плагинов и служб Volumio. ' +
			'Файл до 4 МБ: ' + this._diagnostics.file + '. При выключении журнал очищается.',
		onSave: {type: 'controller', endpoint: ENDPOINT, method: 'saveDiagnostics'},
		saveButton: {label: 'Сохранить', data: ['diagnostic_log']},
		content: [{
			id: 'diagnostic_log', element: 'switch', type: 'boolean',
			label: 'Сохранять общий журнал ошибок',
			description: 'Записывает ошибки и предупреждения всех плагинов, включая ZVUK, Яндекс Музыку и этот плагин, а также необработанные ошибки процесса Volumio. Журнал сохраняется после перезапуска. Включайте на время тестирования; при выключении все его файлы удаляются.',
			value: !!state.diagnosticLog
		}]
	});

	// Главный результат: когда уже можно нажимать Play
	if (state.lastTest) {
		var curReady = BT.playableTime(state.lastTest);
		var prevReady = BT.playableTime(state.previousTest);
		var readyDesc;
		if (curReady === null) {
			readyDesc = 'Не удалось определить время готовности MPD.';
		} else if (prevReady === null) {
			readyDesc = 'Время от старта системы до готовности MPD — можно нажимать Play. Для сравнения нужен ещё один тест.';
		} else {
			var readyDiff = prevReady - curReady;
			var fmtNum = function (v) { return Number(v).toFixed(1).replace('.', ','); };
			if (readyDiff > 0.05) {
				readyDesc = fmtNum(prevReady) + ' − ' + fmtNum(curReady) + ' = ' + fmtNum(readyDiff) + ' с быстрее, чем в прошлый раз.';
			} else if (readyDiff < -0.05) {
				readyDesc = 'Медленнее на ' + fmtNum(Math.abs(readyDiff)) + ' с, чем в прошлый раз (' + fmtNum(prevReady) + ' с).';
			} else {
				readyDesc = 'Столько же, как в прошлый раз (' + fmtNum(prevReady) + ' с).';
			}
		}
		readyDesc += ' Сейчас: ' + self._testContext(state.lastTest) + '.';
		if (state.previousTest) readyDesc += ' Прошлый: ' + self._testContext(state.previousTest) + '.';
		sections.unshift({
			id: 'section_ready', element: 'section', icon: 'fa-play-circle',
			label: curReady !== null ? self._fmtSec(curReady) + ' — готово к воспроизведению' : 'Готово к воспроизведению',
			description: readyDesc,
			content: [this._label('ready_explain', 'Что это значит',
				'Отсчёт от старта ядра/системы до запуска MPD; время прошивки до старта ядра не входит. После этого можно нажимать Play и слышать звук. Подробные замеры — ниже.')]
		});
	}

	// Результаты теста
	var resContent = [];
	if (state.lastTest) {
		resContent.push(this._label('test_last', 'Последний тест', this._testLines(state.lastTest, state.previousTest).join('\n')));
		if (state.previousTest) {
			resContent.push(this._label('test_prev', 'Предыдущий тест', this._testLines(state.previousTest, null).join('\n')));
		}
	} else {
		resContent.push(this._label('test_none', 'Результатов пока нет',
			'Нажмите «Тест: перезагрузить и замерить».'));
	}
	resContent.push(this._label('test_expected', 'Что даёт каждое ускорение',
		TOGGLES.map(function (t) { return t.label + ' — ' + self._impactText(t.id); }).join('\n')));
	sections.push({
		id: 'section_results', element: 'section', label: 'Подробные замеры', icon: 'fa-line-chart',
		description: 'Сравнение последнего и предыдущего теста; выигрыш показан для всего набора включённых ускорений.',
		content: resContent
	});

	// Твики
	var toggleContent = [];
	TOGGLES.forEach(function (t) {
		toggleContent.push({
			id: t.id, element: 'switch', type: 'boolean',
			label: t.label, description: t.description,
			value: !!(state.desired && state.desired[t.id])
		});
	});
	sections.push({
		id: 'section_toggles', element: 'section', label: 'Ускорение запуска', icon: 'fa-sliders',
		description: 'Включённый переключатель применяет оптимизацию. Если выключить один переключатель и нажать «Применить», вернётся только его заводское значение. Плагин сам решит, нужна ли перезагрузка, перезапуск Volumio или ничего: для загрузки и Wi-Fi будет перезагрузка, для UPnP/AirPlay — перезапуск Volumio, для Samba/Bluetooth — без перезапуска.',
		onSave: {type: 'controller', endpoint: ENDPOINT, method: 'saveToggles'},
		saveButton: {label: 'Применить', data: TOGGLES.map(function (t) { return t.id; })},
		content: toggleContent
	});

	// Сеть: только текущая Wi-Fi сеть и её статический IP.
	var net = this._networkInfo();
	var currentSsid = (m.network && m.network.ssid) || '—';
	var otherSsids = net.saved.filter(function (s) { return s && s !== currentSsid; });
	var networkContent = [
		this._label('net_current', 'Текущая сеть',
			currentSsid + ' · ' + ((m.network && m.network.wlanIp) || '—') +
			' · ' + (net.dhcp ? 'DHCP' : 'статический IP')),
		{
			id: 'use_static', element: 'switch', type: 'boolean',
			label: 'Использовать статический IP',
			description: 'Заводское значение: DHCP. При включении применяются IP, маска и шлюз ниже.',
			value: !net.dhcp
		},
		{
			id: 'static_ip', element: 'input', type: 'text',
			label: 'IP-адрес', value: net.ip || ''
		},
		{
			id: 'static_netmask', element: 'input', type: 'text',
			label: 'Маска', value: net.netmask || '255.255.255.0'
		},
		{
			id: 'static_gateway', element: 'input', type: 'text',
			label: 'Шлюз', value: net.gateway || ''
		},
		this._label('net_saved', 'Сохранённые Wi-Fi сети',
			net.saved.length ? net.saved.join(', ') : '—'),
		this._label('net_warning', 'Внимание',
			'При применении настройки сеть на несколько секунд перезапустится. Если управляете через Wi-Fi, соединение может прерваться; Ethernet и локальный доступ через него остаются.')
	];
	if (otherSsids.length) {
		networkContent.splice(networkContent.length - 1, 0,
			this._button('btn_remove_others', 'Удалить другие сохранённые Wi-Fi сети', 'removeOtherNetworks'));
	} else {
		networkContent.splice(networkContent.length - 1, 0,
			this._label('net_no_others', 'Других сохранённых сетей нет',
				'В сохранённых останется только текущая сеть ' + currentSsid + '.'));
	}
	sections.push({
		id: 'section_network', element: 'section', label: 'Сеть', icon: 'fa-wifi',
		description: 'Статический IP для текущей Wi-Fi сети. Другие сохранённые сети можно удалить отдельной кнопкой. Выбор новой SSID/пароля пока делается в стандартных настройках сети Volumio.',
		onSave: {type: 'controller', endpoint: ENDPOINT, method: 'saveNetwork'},
		saveButton: {label: 'Применить сеть', data: ['use_static', 'static_ip', 'static_netmask', 'static_gateway']},
		content: networkContent
	});

	// Скорость накопителей
	var disk = state.diskSpeed;
	var diskContent = [
		this._label('disk_params', 'Желательные параметры',
			'microSD: запись не ниже 10 МБ/с, чтение не ниже 20 МБ/с (лучше карта A1/A2/UHS-I; если Pi видит её как high speed, чтение около 20–25 МБ/с — это предел интерфейса). ' +
			'USB/SSD: скорость порта определяется автоматически — USB 2.0: запись ≥15, чтение ≥25 МБ/с; USB 3.0: запись ≥150, чтение ≥250 МБ/с. ' +
			'Формат NTFS/FUSE может снижать запись; это нормально.'),
		this._label('disk_warning', 'Как проходит тест',
			'Тест пишет временный файл 16 МБ и удаляет его. На microSD это расходует ресурс; запускайте проверку редко и лучше не во время воспроизведения музыки.'),
		this._button('btn_bench_disks', 'Проверить скорость накопителей', 'benchmarkDisks')
	];
	function usbSpeedName(v) {
		if (!v) return '';
		if (v >= 5000) return 'USB 3.x (' + v + ' Мбит/с)';
		if (v >= 480) return 'USB 2.0 (' + v + ' Мбит/с)';
		return v + ' Мбит/с';
	}
	function diskLine(kind, obj, linkSpeed) {
		if (!obj) return 'не найден';
		var w = obj.write !== null && obj.write !== undefined ? obj.write + ' МБ/с' : '—';
		var r = obj.read !== null && obj.read !== undefined ? obj.read + ' МБ/с' : '—';
		var advice = (obj.write === null && obj.read === null)
			? ('не удалось измерить' + (obj.error ? ': ' + obj.error : ''))
			: BT.diskAdvice(kind, obj.write, obj.read, linkSpeed);
		return 'запись ' + w + ', чтение ' + r + ' — ' + advice;
	}
	if (disk) {
		diskContent.push(this._label('disk_sd', 'microSD (/data' + (disk.sd && disk.sd.mode ? ' · ' + disk.sd.mode : '') + ')',
			diskLine('sd', disk.sd)));
		diskContent.push(this._label('disk_usb',
			'USB/SSD' +
			(disk.usb && disk.usb.target ? ' (' + disk.usb.target + ')' : '') +
			(disk.usb && disk.usb.linkSpeed ? ' · ' + usbSpeedName(disk.usb.linkSpeed) : ''),
			disk.usb ? diskLine('usb', disk.usb, disk.usb.linkSpeed) : 'не найден'));
		diskContent.push(this._label('disk_at', 'Когда проверено',
			disk.at ? new Date(disk.at).toLocaleString('ru-RU') : '—'));
	} else {
		diskContent.push(this._label('disk_none', 'Скорость ещё не проверялась',
			'Нажмите кнопку выше.'));
	}
	sections.push({
		id: 'section_disks', element: 'section', label: 'Скорость накопителей', icon: 'fa-hdd-o',
		description: 'Замеры записи и чтения microSD и USB/SSD с рекомендациями. Запускается вручную.',
		content: diskContent
	});

	// Повтор после обновления
	var reapplyContent = [];
	var rel = this._osRelease();
	reapplyContent.push(this._label('reapply_status', 'Версия системы',
		'Сейчас Volumio ' + this._versionString(rel) +
		(state.systemVersion ? ' · сохранено: ' + state.systemVersion + (state.systemBuild ? ' (' + state.systemBuild.slice(0, 10) + ')' : '') : '') +
		(state.reapplyPending ? ' · требуется повторное применение твиков' : ' · твики не требуют повтора')));
	reapplyContent.push({
		id: 'auto_reapply', element: 'switch', type: 'boolean',
		label: 'Автоматически повторять твики после обновления системы',
		description: 'Если включено, при изменении версии Volumio плагин попытается применить твики без ручной кнопки. Для части твиков всё равно потребуется перезагрузка.',
		value: !!state.autoReapply
	});
	reapplyContent.push(this._button('btn_reapply', 'Применить твики заново', 'reapplyToggles'));
	sections.push({
		id: 'section_reapply', element: 'section', label: 'Повтор после обновления', icon: 'fa-history',
		description: 'Если Volumio обновится, настройки ускорений могут сброситься; здесь их можно вернуть вручную или автоматически.',
		onSave: {type: 'controller', endpoint: ENDPOINT, method: 'saveReapply'},
		saveButton: {label: 'Сохранить', data: ['auto_reapply']},
		content: reapplyContent
	});

	// Обновление плагина — в самом низу
	sections.push({
		id: 'section_updates', element: 'section', label: 'Обновления', icon: 'fa-refresh',
		description: this._updatesDescription(),
		content: [
			this._button('btn_check_updates', 'Проверить обновления', 'checkForUpdate'),
			this._button('btn_update', 'Обновить и перезапустить', 'updateAndRestart')
		]
	});

	return {
		page: {label: 'Тюнер загрузки', icon: 'fa-rocket'},
		sections: sections
	};
};

BootTuner.prototype._impactText = function (id) {
	var map = {
		bootdelay: '~6 с',
		splash: 'мало, вместе с Plymouth',
		plymouth: '~2–3 с',
		samba: 'нестабильно, до ~1 с',
		myvolumio: 'до ~25 с до полной готовности',
		upnp: 'общий ~5 с',
		upnp_browser: 'мало',
		airplay: 'общий ~5 с',
		bluetooth: '~1–2 с',
		wireless: '~3 с + ~2 с'
	};
	return map[id] || '—';
};

BootTuner.prototype._getUIConfigAsync = async function () {
	var state = this._loadState();
	this._desiredState(state);
	if (state.testPending && this._testReady()) {
		this._finishTest(state, false);
	}
	var m = this._collectMetricsSync();
	return this._buildUI(state, m);
};

BootTuner.prototype._kewAsync = function (fn) {
	var self = this;
	var defer = libQ.defer();
	Promise.resolve().then(fn).then(function (result) {
		defer.resolve(result);
	}, function (err) {
		self.logger.error('BOOT-TUNER: async action: ' + (err && err.message ? err.message : err));
		defer.reject(err);
	});
	return defer.promise;
};

BootTuner.prototype._errorUIConfig = function (err) {
	return {
		page: {label: 'Тюнер загрузки', icon: 'fa-rocket'},
		sections: [{
			id: 'section_error', element: 'section', label: 'Ошибка', icon: 'fa-exclamation-triangle',
			content: [this._label('error_text', 'Не удалось построить настройки',
				String(err && err.message ? err.message : err))]
		}]
	};
};

BootTuner.prototype.getUIConfig = function () {
	var self = this;
	var defer = libQ.defer();
	self._getUIConfigAsync().then(function (conf) {
		defer.resolve(conf);
	}).catch(function (err) {
		self.logger.error('BOOT-TUNER: getUIConfig: ' + (err && err.message ? err.message : err));
		defer.resolve(self._errorUIConfig(err));
	});
	return defer.promise;
};

BootTuner.prototype.saveToggles = function (data) {
	var self = this;
	return self._kewAsync(function () { return self._saveTogglesAsync(data); });
};

BootTuner.prototype.saveReapply = function (data) {
	var self = this;
	return self._kewAsync(function () { return self._saveReapplyAsync(data); });
};

BootTuner.prototype.saveDiagnostics = function (data) {
	var self = this;
	return self._kewAsync(function () { return self._saveDiagnosticsAsync(data); });
};

BootTuner.prototype.reapplyToggles = function () {
	var self = this;
	return self._kewAsync(function () { return self._reapplyTogglesAsync(); });
};

BootTuner.prototype.saveNetwork = function (data) {
	var self = this;
	return self._kewAsync(function () { return self._saveNetworkAsync(data); });
};

BootTuner.prototype.removeOtherNetworks = function () {
	var self = this;
	return self._kewAsync(function () { return self._removeOtherNetworksAsync(); });
};

BootTuner.prototype.benchmarkDisks = function () {
	var self = this;
	return self._kewAsync(function () { return self._benchmarkDisksAsync(); });
};

BootTuner.prototype.testBoot = function () {
	var self = this;
	return self._kewAsync(function () { return self._testBootAsync(); });
};

BootTuner.prototype.refreshDiagnostics = function () {
	var self = this;
	return self._kewAsync(function () { return self._refreshDiagnosticsAsync(); });
};

BootTuner.prototype.setUIConfig = function () {
	return libQ.resolve({});
};

// ---------- самообновление ----------

BootTuner.prototype._pluginVersion = function () {
	try {
		var p = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
		return p.version || '0.0.0';
	} catch (e) { return '0.0.0'; }
};

BootTuner.prototype._updatesDescription = function () {
	var s = 'Установлена версия ' + this._pluginVersion() + '.';
	if (this._lastCheckedVersion) s += ' На GitHub: ' + this._lastCheckedVersion + '.';
	else s += ' Для проверки нажмите «Проверить обновления».';
	return s;
};

BootTuner.prototype.checkForUpdate = function () {
	var self = this;
	var defer = libQ.defer();
	var localVersion = self._pluginVersion();
	self._updater.checkForUpdate(function (err, info) {
		if (err) {
			self.logger.error('BOOT-TUNER: checkForUpdate: ' + (err.message || err));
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

BootTuner.prototype.updateAndRestart = function () {
	var self = this;
	var defer = libQ.defer();
	self._updater.update(function (err, result) {
		if (err) {
			self.logger.error('BOOT-TUNER: updateAndRestart: ' + (err.message || err));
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
