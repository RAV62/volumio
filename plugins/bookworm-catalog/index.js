'use strict';

const fs = require('fs');
const path = require('path');
const child = require('child_process');
const libQ = require('/volumio/node_modules/kew');
const PluginUpdater = require('./plugin-update');
const ToastProgress = require('./toast-progress');

const CATEGORY = 'system_controller';
const NAME = 'bookworm-catalog';
const ENDPOINT = CATEGORY + '/' + NAME;
const CONFIG_DIR = '/data/configuration/' + CATEGORY + '/' + NAME;
const CONFIG_FILE = CONFIG_DIR + '/config.json';
const CACHE_FILE = CONFIG_DIR + '/catalog-cache.json';
const TMP_ROOT = '/data/temp/bookworm-catalog';
const LOG_FILE = '/tmp/bookworm-catalog-install.log';
const CACHE_TTL = 12 * 60 * 60 * 1000;
const MAX_CACHE_AGE = 24 * 60 * 60 * 1000;
// Меняйте вместе с форматом списка. Старый кэш может не знать о только что
// опубликованном плагине и не должен скрывать его весь оставшийся TTL.
const CACHE_SCHEMA_VERSION = 2;
const RESTART_DELAY = 5000;
const USER_AGENT = 'volumio-bookworm-catalog';
const PICK_PREFIX = 'catalog_pick_';
const INSTALL_PROGRESS_MESSAGE = 'Устанавливаю или обновляю выбранные плагины… Это может занять несколько минут. Не выключайте питание.';

// repoPath — папка внутри репозитория, в которой лежат папки плагинов.
const SOURCES = {
	official: {
		id: 'official',
		label: 'Официальный Volumio',
		repo: 'volumio/volumio-plugins-sources-bookworm',
		branch: 'master',
		repoPath: ''
	},
	rav62: {
		id: 'rav62',
		label: 'RAV62 — наши плагины',
		repo: 'RAV62/volumio',
		branch: 'main',
		repoPath: 'plugins'
	}
};
const SOURCE_ORDER = ['official', 'rav62'];
const DEFAULT_SOURCE = 'official';

const CATEGORY_LABELS = {
	music_service: 'Музыкальные сервисы',
	audio_interface: 'Аудиоинтерфейсы',
	miscellanea: 'Разное',
	system_controller: 'Система',
	system_hardware: 'Системное оборудование',
	user_interface: 'Интерфейс'
};

module.exports = BookwormCatalog;

function BookwormCatalog(context) {
	var self = this;
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this._catalogs = {};
	this._catalogPromises = {};
	this._installing = false;
	this._installQueue = null;
	this._updateInfo = null;
	this._updater = PluginUpdater.createUpdater({
		repo: 'RAV62/volumio',
		repoPath: 'plugins/bookworm-catalog',
		branch: 'main',
		root: __dirname,
		logger: this.logger,
		userAgent: USER_AGENT,
		skipFiles: ['config.json', '.gitignore', '.gitattributes'],
		skipPrefixes: ['screenshots/'],
		runInstall: false,
		restart: true,
		restartDelay: RESTART_DELAY,
		onUpdateAvailable: function (info) {
			self._onUpdateAvailable(info);
		}
	});
}

BookwormCatalog.prototype.getConfigurationFiles = function () {
	return ['config.json'];
};

BookwormCatalog.prototype.getPluginId = function () {
	return ENDPOINT;
};

BookwormCatalog.prototype.onVolumioStart = function () {
	var self = this;
	var defer = libQ.defer();
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		if (!fs.existsSync(CONFIG_FILE)) {
			fs.writeFileSync(CONFIG_FILE, JSON.stringify({ source: DEFAULT_SOURCE }, null, 2), 'utf8');
		}
	} catch (e) {
		self.logger.error('BOOKWORM-CATALOG: не удалось создать каталог настроек: ' + e.message);
	}
	defer.resolve({});
	return defer.promise;
};

BookwormCatalog.prototype.onStart = function () {
	var self = this;
	var defer = libQ.defer();
	// Прогреваем выбранный список в фоне, чтобы настройки открывались быстрее.
	self._ensureCatalog(false).then(null, function (e) {
		self.logger.error('BOOKWORM-CATALOG: предзагрузка каталога: ' + e.message);
	});
	try { self._updater.startAutoCheck(); } catch (e) {
		self.logger.error('BOOKWORM-CATALOG: автообновление: ' + (e.message || e));
	}
	defer.resolve({});
	return defer.promise;
};

BookwormCatalog.prototype.onStop = function () {
	var self = this;
	var defer = libQ.defer();
	try { self._updater.stopAutoCheck(); } catch (e) {}
	defer.resolve({});
	return defer.promise;
};

BookwormCatalog.prototype.getUIConfig = function () {
	var self = this;
	var defer = libQ.defer();
	self._ensureCatalog(false).then(function (catalog) {
		try {
			defer.resolve(self._buildUIConfig(catalog));
		} catch (e) {
			self.logger.error('BOOKWORM-CATALOG: UI: ' + e.message);
			defer.resolve(self._errorUIConfig(e.message));
		}
	}, function (e) {
		self.logger.error('BOOKWORM-CATALOG: каталог: ' + e.message);
		defer.resolve(self._errorUIConfig(e.message));
	});
	return defer.promise;
};

BookwormCatalog.prototype._pushUIConfig = function () {
	var self = this;
	try {
		self.getUIConfig().then(function (conf) {
			if (self.commandRouter && typeof self.commandRouter.broadcastMessage === 'function') {
				self.commandRouter.broadcastMessage('pushUiConfig', conf);
			}
		}, function () {});
	} catch (e) {}
};

BookwormCatalog.prototype.refreshCatalog = function () {
	var self = this;
	var defer = libQ.defer();
	self._ensureCatalog(true).then(function (catalog) {
		self._pushUIConfig();
		self.commandRouter.pushToastMessage(
			'info',
			'Каталог плагинов',
			'Список обновлён: ' + catalog.plugins.length + ' плагинов. Отметьте нужные переключатели.'
		);
		defer.resolve({});
	}, function (e) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Не удалось обновить список: ' + e.message);
		defer.resolve({});
	});
	return defer.promise;
};

BookwormCatalog.prototype.saveSource = function (data) {
	var self = this;
	var id = fieldValue(data, 'catalog_source');
	if (typeof id !== 'string' || !SOURCES[id]) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Выберите источник из списка.');
		return libQ.resolve({});
	}
	try {
		var cfg = self._readConfig();
		cfg.source = id;
		delete cfg.selected;
		self._writeConfig(cfg);
	} catch (e) {
		self.logger.error('BOOKWORM-CATALOG: сохранение источника: ' + e.message);
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Не удалось сохранить источник: ' + e.message);
		return libQ.resolve({});
	}
	self.commandRouter.pushToastMessage('info', 'Каталог плагинов', 'Источник: ' + SOURCES[id].label + '. Загружаю список.');
	self._pushUIConfig();
	return libQ.resolve({});
};

BookwormCatalog.prototype._onUpdateAvailable = function (info) {
	var self = this;
	if (!info || !info.updateAvailable) return;
	self._updateInfo = info;
	self.commandRouter.pushToastMessage('success', 'Каталог плагинов',
		'Доступно обновление каталога: ' + info.localVersion + ' → ' + info.remoteVersion + '.');
	self._pushUIConfig();
};

BookwormCatalog.prototype._startInstallProgress = function () {
	var self = this;
	return ToastProgress.startToastPulse({
		emit: function (type, message) {
			self.commandRouter.pushToastMessage(type, 'Каталог плагинов', message);
		},
		message: INSTALL_PROGRESS_MESSAGE,
		heartbeatMs: self._progressHeartbeatMs
	});
};

BookwormCatalog.prototype.installSelected = function (data) {
	var self = this;

	if (self._installing) {
		self.commandRouter.pushToastMessage('warning', 'Каталог плагинов', 'Другая установка ещё выполняется.');
		return libQ.resolve({});
	}

	self._installing = true;
	var sourceId = self._currentSourceId();
	var work = (async function () {
		var pulse = null;
		try {
			var catalog = await self._ensureCatalog(false, sourceId);
			var actions = self._actionsForCatalog(catalog, self._installedVersions());
			var selected = actions.filter(function (item) {
				return fieldValue(data, item.id) === true;
			});
			if (!selected.length) {
				self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Отметьте переключателями нужные плагины.');
				return;
			}

			// Один тост на всю очередь: WebUI показывает его 5 секунд, поэтому
			// поддерживаем жизнь пульсом. Промежуточные тосты не нужны — они
			// перекрывали бы прогресс и создавали очередь сообщений.
			pulse = self._startInstallProgress();
			pulse.start();

			var done = [];
			var failed = [];
			for (var i = 0; i < selected.length; i++) {
				var plugin = selected[i].plugin;
				try {
					var result = await self._installPlugin(plugin.dir, sourceId);
					done.push(result);
					self.logger.info('BOOKWORM-CATALOG: готово: ' + result.prettyName + ' ' + result.plugin.version);
				} catch (e) {
					failed.push(plugin.prettyName + ': ' + e.message);
					self.logger.error('BOOKWORM-CATALOG: действие с ' + plugin.dir + ': ' + e.message);
				}
			}

			pulse.stop();
			pulse = null;
			if (done.length) {
				self._scheduleRestart(RESTART_DELAY);
				var message = 'Готово: ' + done.length + ' — установлено или обновлено. Volumio перезапустится через ' +
					Math.round(RESTART_DELAY / 1000) + ' с; новые плагины после перезапуска включите в Installed Plugins.';
				if (failed.length) message += ' Не удалось: ' + failed.length + '. Подробности в журнале.';
				self.commandRouter.pushToastMessage(failed.length ? 'warning' : 'success', 'Каталог плагинов', message);
			} else if (failed.length) {
				self.commandRouter.pushToastMessage('error', 'Каталог плагинов',
					'Ничего не установлено. Ошибок: ' + failed.length + '. Подробности в журнале.');
			}
		} catch (e) {
			if (pulse) pulse.stop();
			pulse = null;
			self.logger.error('BOOKWORM-CATALOG: установка: ' + (e.message || e));
			self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Ошибка: ' + (e.message || e));
		} finally {
			if (pulse) pulse.stop();
			self._installing = false;
			self._pushUIConfig();
		}
	})();
	self._installQueue = work;
	return libQ.resolve({});
};

BookwormCatalog.prototype.checkForUpdate = function () {
	var self = this;
	var defer = libQ.defer();
	try {
		self._updater.checkForUpdate(function (err, info) {
			if (err) {
				self.logger.error('BOOKWORM-CATALOG: проверка обновления: ' + (err.message || err));
				self.commandRouter.pushToastMessage('error', 'Каталог плагинов',
					'Не удалось проверить обновление: ' + (err.message || err));
				defer.resolve({});
				return;
			}
			self._updateInfo = info;
			if (info && info.updateAvailable) {
				self.commandRouter.pushToastMessage('success', 'Каталог плагинов',
					'Доступно обновление каталога: ' + info.localVersion + ' → ' + info.remoteVersion + '.');
			} else {
				self.commandRouter.pushToastMessage('success', 'Каталог плагинов',
					'Обновлений нет: установлена ' + (info && info.localVersion || '?') + '.');
			}
			self._pushUIConfig();
			defer.resolve({});
		});
	} catch (e) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов',
			'Не удалось проверить обновление: ' + (e.message || e));
		defer.resolve({});
	}
	return defer.promise;
};

BookwormCatalog.prototype.updateAndRestart = function () {
	var self = this;
	var defer = libQ.defer();
	try {
		self._updater.update(function (err, result) {
			if (err) {
				self.logger.error('BOOKWORM-CATALOG: обновление: ' + (err.message || err));
				self.commandRouter.pushToastMessage('error', 'Каталог плагинов',
					'Обновление не удалось: ' + (err.message || err) + '. Установленная версия не изменена.');
				defer.resolve({});
				return;
			}
			if (!result || !result.updated) {
				self.commandRouter.pushToastMessage('success', 'Каталог плагинов', 'Все файлы уже актуальны.');
				defer.resolve({});
				return;
			}
			self.commandRouter.pushToastMessage('success', 'Каталог плагинов',
				'Каталог обновлён до ' + result.version + '. Volumio перезапустится через ' +
				Math.round(RESTART_DELAY / 1000) + ' с.');
			defer.resolve({});
		});
	} catch (e) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов',
			'Обновление не удалось: ' + (e.message || e));
		defer.resolve({});
	}
	return defer.promise;
};

BookwormCatalog.prototype._readConfig = function () {
	try {
		return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) || {};
	} catch (e) {
		return {};
	}
};

BookwormCatalog.prototype._writeConfig = function (cfg) {
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
	} catch (e) {
		this.logger.error('BOOKWORM-CATALOG: запись настроек: ' + e.message);
	}
};

BookwormCatalog.prototype._currentSourceId = function () {
	var cfg = this._readConfig();
	if (typeof cfg.source === 'string' && SOURCES[cfg.source]) return cfg.source;
	return DEFAULT_SOURCE;
};

BookwormCatalog.prototype._cacheFile = function (sourceId) {
	if (sourceId === 'official') return CACHE_FILE;
	return CONFIG_DIR + '/catalog-cache-' + sourceId + '.json';
};

BookwormCatalog.prototype._readCache = function (sourceId) {
	try {
		var cache = JSON.parse(fs.readFileSync(this._cacheFile(sourceId || 'official'), 'utf8'));
		if (!cache || cache.schemaVersion !== CACHE_SCHEMA_VERSION ||
			!Array.isArray(cache.plugins) || !Array.isArray(cache.tree)) return null;
		// Кэш v0.1.0 был только для официального источника и не содержал sourceId.
		if (!cache.sourceId) cache.sourceId = 'official';
		if (cache.sourceId !== (sourceId || 'official')) return null;
		return cache;
	} catch (e) {
		// кэша ещё нет или он повреждён
	}
	return null;
};

BookwormCatalog.prototype._writeCache = function (cache) {
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		fs.writeFileSync(this._cacheFile(cache.sourceId || 'official'), JSON.stringify(cache), 'utf8');
	} catch (e) {
		this.logger.error('BOOKWORM-CATALOG: запись кэша: ' + e.message);
	}
};

BookwormCatalog.prototype._ensureCatalog = function (force, sourceId) {
	var self = this;
	var id = sourceId && SOURCES[sourceId] ? sourceId : self._currentSourceId();
	if (!force && self._catalogs[id]) return libQ.resolve(self._catalogs[id]);
	if (self._catalogPromises[id]) return libQ.resolve(self._catalogPromises[id]);

	var pending = (async function () {
		var cache = self._readCache(id);
		var cacheAge = cache ? Date.now() - Number(cache.fetchedAt || 0) : Infinity;
		if (!force && cache && cacheAge < CACHE_TTL) {
			self._catalogs[id] = cache;
			return cache;
		}
		try {
			var fresh = await self._fetchCatalog(id);
			self._catalogs[id] = fresh;
			self._writeCache(fresh);
			return fresh;
		} catch (e) {
			if (cache && cacheAge < MAX_CACHE_AGE) {
				self.logger.error('BOOKWORM-CATALOG: не удалось обновить список, used cache: ' + e.message);
				self._catalogs[id] = cache;
				return cache;
			}
			throw e;
		}
	})();
	self._catalogPromises[id] = pending;
	// Свежий кэш возвращается из async-функции синхронно: finally выполнился бы
	// до присваивания pending и навсегда оставил бы старый запрос в очереди.
	function clearPending() {
		if (self._catalogPromises[id] === pending) delete self._catalogPromises[id];
	}
	pending.then(clearPending, clearPending);
	return libQ.resolve(pending);
};

BookwormCatalog.prototype._fetchCatalog = async function (sourceId) {
	var self = this;
	var source = SOURCES[sourceId] || SOURCES[DEFAULT_SOURCE];
	var prefix = source.repoPath ? source.repoPath + '/' : '';
	var treeRes = await self._fetch(githubTreeUrl(source), 25000);
	var tree = await treeRes.json();
	if (!tree || tree.truncated || !Array.isArray(tree.tree)) {
		throw new Error('GitHub вернул неполное дерево репозитория');
	}
	var packagePaths = tree.tree.filter(function (e) {
		if (!e || e.type !== 'blob' || e.path.indexOf(prefix) !== 0) return false;
		return /^[^/]+\/package\.json$/.test(e.path.slice(prefix.length));
	}).map(function (e) { return e.path; });
	if (!packagePaths.length) throw new Error('В репозитории не найдены плагины');

	var packages = await mapLimit(packagePaths, 8, async function (p) {
		try {
			var res = await self._fetch(githubRawBase(source) + encodePath(p), 20000);
			var pkg = await res.json();
			return { path: p, pkg: pkg };
		} catch (e) {
			self.logger.error('BOOKWORM-CATALOG: package.json ' + p + ': ' + e.message);
			return null;
		}
	});

	var arch = self._currentArch();
	var plugins = [];
	packages.forEach(function (item) {
		if (!item || !item.pkg) return;
		var pkg = item.pkg;
		var info = pkg.volumio_info || {};
		var repoDir = item.path.slice(0, item.path.length - '/package.json'.length);
		var dir = repoDir.slice(prefix.length);
		var os = Array.isArray(info.os) ? info.os : [];
		var archs = Array.isArray(info.architectures) ? info.architectures : [];
		if (os.length && os.indexOf('bookworm') === -1) return;
		// Пустой список (как у наших плагинов) означает «для всех архитектур».
		if (archs.length && archs.indexOf(arch) === -1) return;
		plugins.push({
			dir: dir,
			repoDir: repoDir,
			name: pkg.name || dir,
			prettyName: info.prettyName || pkg.name || dir,
			version: pkg.version || '',
			category: pkg.category || info.plugin_type || 'miscellanea',
			icon: info.icon || '',
			description: pkg.description || '',
			author: pkg.author || '',
			architectures: archs,
			os: os
		});
	});
	plugins.sort(function (a, b) {
		var ca = CATEGORY_LABELS[a.category] || a.category;
		var cb = CATEGORY_LABELS[b.category] || b.category;
		if (ca !== cb) return ca < cb ? -1 : 1;
		return String(a.prettyName).toLowerCase() < String(b.prettyName).toLowerCase() ? -1 : 1;
	});

	return {
		schemaVersion: CACHE_SCHEMA_VERSION,
		sourceId: source.id,
		sourceLabel: source.label,
		repo: source.repo,
		branch: source.branch,
		repoPath: source.repoPath,
		os: 'bookworm',
		arch: arch,
		fetchedAt: Date.now(),
		tree: tree.tree.filter(function (e) { return e && e.type === 'blob'; }),
		plugins: plugins
	};
};

BookwormCatalog.prototype._fetch = async function (url, timeout) {
	var controller = new AbortController();
	var timer = setTimeout(function () { controller.abort(); }, timeout || 20000);
	try {
		var res = await fetch(url, {
			signal: controller.signal,
			redirect: 'follow',
			headers: { 'User-Agent': USER_AGENT }
		});
		if (!res.ok) throw new Error('HTTP ' + res.status + ' ' + url);
		return res;
	} catch (e) {
		if (e && e.name === 'AbortError') throw new Error('таймаут запроса');
		throw e;
	} finally {
		clearTimeout(timer);
	}
};

BookwormCatalog.prototype._currentArch = function () {
	try {
		return child.execSync('/usr/bin/dpkg --print-architecture', { encoding: 'utf8' }).trim();
	} catch (e) {
		if (process.arch === 'arm') return 'armhf';
		if (process.arch === 'x64') return 'amd64';
		return process.arch;
	}
};

// Возвращает объект { 'категория/имя': 'версия' } для реально установленных плагинов.
BookwormCatalog.prototype._installedVersions = function () {
	var result = {};
	try {
		var groups = fs.readdirSync('/data/plugins');
		groups.forEach(function (group) {
			var groupDir = path.join('/data/plugins', group);
			try {
				if (!fs.statSync(groupDir).isDirectory()) return;
				fs.readdirSync(groupDir).forEach(function (folder) {
					try {
						var pluginDir = path.join(groupDir, folder);
						if (!fs.statSync(pluginDir).isDirectory()) return;
						var pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
						var info = pkg.volumio_info || {};
						var category = info.plugin_type || group;
						var name = pkg.name || folder;
						result[category + '/' + name] = String(pkg.version || '0.0.0');
					} catch (e) {}
				});
			} catch (e) {}
		});
	} catch (e) {
		// список установленных недоступен — просто не помечаем
	}
	return result;
};

BookwormCatalog.prototype._pluginAction = function (plugin, installed) {
	var key = plugin.category + '/' + plugin.name;
	if (!Object.prototype.hasOwnProperty.call(installed, key)) return { type: 'install', localVersion: null };
	var local = installed[key];
	return PluginUpdater.compareVersions(plugin.version, local) > 0
		? { type: 'update', localVersion: local }
		: null;
};

BookwormCatalog.prototype._switchId = function (plugin) {
	return PICK_PREFIX + Buffer.from(String(plugin.repoDir || plugin.dir), 'utf8').toString('hex');
};

BookwormCatalog.prototype._actionsForCatalog = function (catalog, installed) {
	var self = this;
	var actions = [];
	((catalog && catalog.plugins) || []).forEach(function (plugin) {
		var action = self._pluginAction(plugin, installed || {});
		if (!action) return;
		actions.push({ id: self._switchId(plugin), plugin: plugin, action: action });
	});
	return actions;
};

BookwormCatalog.prototype._buildSourceSection = function () {
	var selectedId = this._currentSourceId();
	var options = SOURCE_ORDER.map(function (id) {
		return { value: id, label: SOURCES[id].label };
	});
	var selected = options.filter(function (o) { return o.value === selectedId; })[0] || options[0];
	return {
		id: 'catalog_source_section',
		element: 'section',
		label: 'Источник каталога',
		icon: 'fa-github',
		description: 'Официальный список Volumio или наши плагины из GitHub. После смены источника список плагинов перестроится.',
		onSave: { type: 'controller', endpoint: ENDPOINT, method: 'saveSource' },
		saveButton: { label: 'Показать плагины', data: ['catalog_source'] },
		content: [{
			id: 'catalog_source',
			type: 'select',
			element: 'select',
			label: 'Откуда брать плагины',
			options: options,
			value: selected
		}]
	};
};

BookwormCatalog.prototype._buildUpdateSection = function () {
	var info = this._updateInfo;
	var status = 'Проверьте наличие новой версии каталога на GitHub.';
	if (info && info.updateAvailable) {
		status = 'Доступно обновление: установлена ' + info.localVersion + ', на GitHub ' + info.remoteVersion + '.';
	} else if (info) {
		status = 'Установлена последняя версия ' + info.localVersion + '.';
	}
	return {
		id: 'catalog_self_update',
		element: 'section',
		label: 'Обновление каталога',
		icon: 'fa-refresh',
		description: status + ' Автоматическая проверка выполняется в фоне; обновление перезапустит Volumio.',
		content: [
			{
				id: 'catalog_check_update',
				type: 'button',
				element: 'button',
				label: 'Проверить обновление',
				onClick: { type: 'plugin', endpoint: ENDPOINT, method: 'checkForUpdate' }
			},
			{
				id: 'catalog_update_self',
				type: 'button',
				element: 'button',
				label: 'Обновить каталог и перезапустить',
				onClick: { type: 'plugin', endpoint: ENDPOINT, method: 'updateAndRestart' }
			}
		]
	};
};

BookwormCatalog.prototype._buildUIConfig = function (catalog) {
	var self = this;
	var plugins = (catalog && catalog.plugins) || [];
	var source = SOURCES[catalog.sourceId] || SOURCES[DEFAULT_SOURCE];
	var installed = this._installedVersions();
	var content = [];
	var pickIds = [];

	plugins.forEach(function (plugin) {
		var categoryLabel = CATEGORY_LABELS[plugin.category] || plugin.category;
		var prefix = '[' + categoryLabel + '] ' + plugin.prettyName;
		var action = self._pluginAction(plugin, installed);
		if (action && action.type === 'install') {
			var installId = self._switchId(plugin);
			pickIds.push(installId);
			content.push({
				id: installId,
				type: 'switch',
				element: 'switch',
				label: prefix + ' ' + plugin.version + ' — установить',
				description: shortText(plugin.description, 200),
				value: false
			});
		} else if (action && action.type === 'update') {
			var updateId = self._switchId(plugin);
			pickIds.push(updateId);
			content.push({
				id: updateId,
				type: 'switch',
				element: 'switch',
				label: prefix + ' — обновить: ' + action.localVersion + ' → ' + plugin.version,
				description: shortText(plugin.description, 200),
				value: false
			});
		} else {
			content.push({
				id: 'installed_' + self._switchId(plugin),
				type: 'label',
				element: 'label',
				label: prefix + ' ' + plugin.version + ' — установлен, обновление не нужно'
			});
		}
	});

	if (!plugins.length) {
		content.push({
			id: 'catalog_empty',
			type: 'label',
			element: 'label',
			label: 'В этом источнике нет плагинов для архитектуры ' + (catalog.arch || '?') + '.'
		});
	}
	content.push({
		id: 'refreshCatalog',
		type: 'button',
		element: 'button',
		label: 'Обновить список',
		onClick: { type: 'plugin', endpoint: ENDPOINT, method: 'refreshCatalog' }
	});

	var pluginsSection = {
		id: 'catalog_plugins',
		element: 'section',
		label: 'Плагины: ' + source.label,
		icon: 'fa-shopping-bag',
		description: 'Источник: ' + source.repo + ' (' + source.branch + '). Показано ' + plugins.length +
			' плагинов для архитектуры ' + (catalog.arch || '?') +
			'. Отметьте переключатели и нажмите «Установить выбранные». Уже установленные актуальные версии помечены «обновление не нужно». ' +
			'После установки Volumio перезапустится; новые плагины нужно включить в Installed Plugins.',
		content: content
	};
	if (pickIds.length) {
		pluginsSection.onSave = { type: 'controller', endpoint: ENDPOINT, method: 'installSelected' };
		pluginsSection.saveButton = { label: 'Установить выбранные', data: pickIds };
	}

	return {
		page: { label: 'Каталог плагинов', icon: 'fa-shopping-bag' },
		sections: [this._buildSourceSection(), pluginsSection, this._buildUpdateSection()]
	};
};

BookwormCatalog.prototype._errorUIConfig = function (message) {
	return {
		page: { label: 'Каталог плагинов', icon: 'fa-shopping-bag' },
		sections: [
			this._buildSourceSection(),
			{
				id: 'catalog_error',
				element: 'section',
				label: 'Каталог недоступен',
				icon: 'fa-exclamation-triangle',
				description: 'Не удалось получить список плагинов: ' + message +
					'. Проверьте доступ к GitHub и нажмите «Обновить список».',
				content: [{
					id: 'refreshCatalog',
					type: 'button',
					element: 'button',
					label: 'Обновить список',
					onClick: { type: 'plugin', endpoint: ENDPOINT, method: 'refreshCatalog' }
				}]
			},
			this._buildUpdateSection()
		]
	};
};

BookwormCatalog.prototype._installPlugin = async function (dir, sourceId) {
	var self = this;
	var catalog = await self._ensureCatalog(false, sourceId);
	var plugin = catalog.plugins.filter(function (p) { return p.dir === dir; })[0];
	if (!plugin) throw new Error('плагин не найден в каталоге');
	var source = SOURCES[catalog.sourceId] || SOURCES[sourceId] || SOURCES[DEFAULT_SOURCE];
	var action = self._pluginAction(plugin, self._installedVersions());
	if (!action) throw new Error('плагин уже установлен, обновление не нужно');

	var repoDir = plugin.repoDir || plugin.dir;
	var root = path.join(TMP_ROOT, source.id, dir);
	var rootAbs = path.resolve(root);
	fs.rmSync(rootAbs, { recursive: true, force: true });
	fs.mkdirSync(rootAbs, { recursive: true });

	var entries = catalog.tree.filter(function (e) {
		return e.type === 'blob' && e.path.indexOf(repoDir + '/') === 0;
	});
	if (!entries.length) throw new Error('в репозитории нет файлов плагина ' + dir);
	self.logger.info('BOOKWORM-CATALOG: ' + (action.type === 'update' ? 'обновляю ' : 'скачиваю ') +
		plugin.prettyName + ' (' + entries.length + ' файлов)');

	await mapLimit(entries, 8, async function (entry) {
		var rel = entry.path.slice(repoDir.length + 1);
		var dest = path.resolve(rootAbs, rel);
		if (dest.indexOf(rootAbs + path.sep) !== 0) throw new Error('недопустимый путь ' + entry.path);
		var res = await self._fetch(githubRawBase(source) + encodePath(entry.path), 20000);
		var data = Buffer.from(await res.arrayBuffer());
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, data);
		if ((entry.mode || '').slice(-3) === '755' || /\.sh$/i.test(rel)) {
			try { fs.chmodSync(dest, 0o755); } catch (e) {}
		}
	});
	self.logger.info('BOOKWORM-CATALOG: запускаю volumio plugin ' + action.type);
	var result = await self._runInstall(rootAbs, action.type);
	fs.rmSync(rootAbs, { recursive: true, force: true });
	return {
		prettyName: plugin.prettyName,
		log: result.log,
		plugin: plugin,
		action: action.type,
		localVersion: action.localVersion
	};
};

BookwormCatalog.prototype._runInstall = function (cwd, action) {
	var self = this;
	var method = action === 'update' ? 'update' : 'install';
	return new Promise(function (resolve, reject) {
		var volumioCmd = fs.existsSync('/usr/local/bin/volumio') ? '/usr/local/bin/volumio' : 'volumio';
		var childProc = child.spawn(volumioCmd, ['plugin', method], {
			cwd: cwd,
			env: process.env
		});
		var log = '';
		var finished = false;
		var settleTimer = null;
		function clearTimers() {
			clearTimeout(timer);
			if (settleTimer) clearTimeout(settleTimer);
			settleTimer = null;
		}
		var timer = setTimeout(function () {
			if (finished) return;
			finished = true;
			clearTimers();
			try { childProc.kill('SIGTERM'); } catch (e) {}
			reject(new Error('таймаут операции (15 минут)'));
		}, 15 * 60 * 1000);

		function append(data) {
			if (log.length < 200000) log += data.toString();
			// Помощник `volumio plugin update` в русской локали не завершает
			// процесс после успешного обновления: он ждёт английскую строку
			// статуса. Progress: 100 — финальный статус и для install, и для
			// update, поэтому даём процессу короткую паузу на завершение, а
			// затем закрываем зависший помощник сами. Файлы и enablePlugin
			// к этому моменту уже обработаны его родительским процессом.
			if (!settleTimer && /(^|[\r\n])Progress:\s*100(?:\r?\n|$)/.test(log)) {
				var graceMs = typeof self._installCompleteGraceMs === 'number' ? self._installCompleteGraceMs : 2000;
				settleTimer = setTimeout(function () {
					if (finished) return;
					finished = true;
					clearTimers();
					try { childProc.kill('SIGTERM'); } catch (e) {}
					try { fs.writeFileSync(LOG_FILE, log, 'utf8'); } catch (e) {}
					resolve({ log: log });
				}, graceMs);
				if (typeof settleTimer.unref === 'function') settleTimer.unref();
			}
		}
		childProc.stdout.on('data', append);
		childProc.stderr.on('data', append);
		childProc.stdin.on('error', function () {});
		childProc.on('error', function (e) {
			if (finished) return;
			finished = true;
			clearTimers();
			reject(e);
		});
		childProc.on('close', function (code) {
			if (finished) return;
			finished = true;
			clearTimers();
			try { fs.writeFileSync(LOG_FILE, log, 'utf8'); } catch (e) {}
			if (code === 0) resolve({ log: log });
			else reject(new Error('volumio plugin ' + method + ' завершился с кодом ' + code + '; лог: ' + LOG_FILE));
		});
		// На всякий случай отвечаем на возможный inquirer-вопрос подтверждения.
		try { childProc.stdin.write('y\n'); childProc.stdin.end(); } catch (e) {}
	});
};

BookwormCatalog.prototype._scheduleRestart = function (delay) {
	var self = this;
	var ms = typeof delay === 'number' ? delay : RESTART_DELAY;
	var timer = setTimeout(function () {
		child.exec('sudo systemctl restart volumio', function (err) {
			if (err) self.logger.error('BOOKWORM-CATALOG: перезапуск Volumio: ' + (err.message || err));
		});
	}, ms);
	if (timer && typeof timer.unref === 'function') timer.unref();
	return timer;
};

function githubTreeUrl(source) {
	return 'https://api.github.com/repos/' + source.repo + '/git/trees/' + encodeURIComponent(source.branch) + '?recursive=1';
}

function githubRawBase(source) {
	return 'https://raw.githubusercontent.com/' + source.repo + '/' + encodeURIComponent(source.branch) + '/';
}

function fieldValue(data, key) {
	if (!data || typeof data !== 'object') return undefined;
	var value = data[key];
	if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')) return value.value;
	return value;
}

function shortText(text, max) {
	var s = String(text || '').replace(/\s+/g, ' ').trim();
	if (s.length <= max) return s;
	return s.slice(0, max - 1) + '…';
}

function mapLimit(items, limit, fn) {
	var index = 0;
	var results = new Array(items.length);
	function worker() {
		var i = index++;
		if (i >= items.length) return Promise.resolve();
		return Promise.resolve(fn(items[i], i)).then(function (result) {
			results[i] = result;
			return worker();
		});
	}
	var workers = [];
	for (var i = 0; i < Math.min(limit, items.length); i++) workers.push(worker());
	return Promise.all(workers).then(function () { return results; });
}

function encodePath(p) {
	return p.split('/').map(encodeURIComponent).join('/');
}
