'use strict';

const fs = require('fs');
const path = require('path');
const child = require('child_process');
const libQ = require('/volumio/node_modules/kew');

const REPO = 'volumio/volumio-plugins-sources-bookworm';
const BRANCH = 'master';
const TREE_URL = 'https://api.github.com/repos/' + REPO + '/git/trees/' + BRANCH + '?recursive=1';
const RAW_BASE = 'https://raw.githubusercontent.com/' + REPO + '/' + BRANCH + '/';

const CATEGORY = 'system_controller';
const NAME = 'bookworm-catalog';
const ENDPOINT = CATEGORY + '/' + NAME;
const CONFIG_DIR = '/data/configuration/' + CATEGORY + '/' + NAME;
const CONFIG_FILE = CONFIG_DIR + '/config.json';
const CACHE_FILE = CONFIG_DIR + '/catalog-cache.json';
const TMP_ROOT = '/data/temp/bookworm-catalog';
const CACHE_TTL = 12 * 60 * 60 * 1000;
const MAX_CACHE_AGE = 24 * 60 * 60 * 1000;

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
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this._catalog = null;
	this._catalogPromise = null;
	this._installing = false;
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
			fs.writeFileSync(CONFIG_FILE, JSON.stringify({ selected: '' }, null, 2), 'utf8');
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
	// Прогреваем список в фоне, чтобы настройки открывались быстрее.
	self._ensureCatalog(false).fail(function (e) {
		self.logger.error('BOOKWORM-CATALOG: предзагрузка каталога: ' + e.message);
	});
	defer.resolve({});
	return defer.promise;
};

BookwormCatalog.prototype.onStop = function () {
	var defer = libQ.defer();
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
	}).fail(function (e) {
		self.logger.error('BOOKWORM-CATALOG: каталог: ' + e.message);
		defer.resolve(self._errorUIConfig(e.message));
	});
	return defer.promise;
};

BookwormCatalog.prototype.refreshCatalog = function () {
	var self = this;
	var defer = libQ.defer();
	self._ensureCatalog(true).then(function (catalog) {
		self.commandRouter.pushToastMessage(
			'success',
			'Каталог плагинов',
			'Список обновлён: ' + catalog.plugins.length + ' плагинов. Закройте и откройте настройки заново.'
		);
		defer.resolve({});
	}).fail(function (e) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Не удалось обновить список: ' + e.message);
		defer.resolve({});
	});
	return defer.promise;
};

BookwormCatalog.prototype.installSelected = function (data) {
	var self = this;
	var dir = null;
	var value = data && data.plugin;
	if (value && typeof value === 'object') value = value.value;
	if (typeof value === 'string') dir = value;

	if (!dir) {
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Выберите плагин в списке.');
		return libQ.resolve({});
	}
	if (self._installing) {
		self.commandRouter.pushToastMessage('warning', 'Каталог плагинов', 'Другая установка ещё выполняется.');
		return libQ.resolve({});
	}

	self._saveSelected(dir);
	self._installing = true;
	self.commandRouter.pushToastMessage('info', 'Каталог плагинов', 'Начинаю установку. Это может занять несколько минут.');
	self._installPlugin(dir).then(function (result) {
		self.commandRouter.pushToastMessage(
			'success',
			'Каталог плагинов',
			'Плагин установлен: ' + result.prettyName + '. Включите его в Installed Plugins.'
		);
	}).catch(function (e) {
		self.logger.error('BOOKWORM-CATALOG: установка ' + dir + ': ' + e.message);
		self.commandRouter.pushToastMessage('error', 'Каталог плагинов', 'Ошибка установки: ' + e.message);
	}).finally(function () {
		self._installing = false;
	});
	return libQ.resolve({});
};

BookwormCatalog.prototype._readConfig = function () {
	try {
		return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
	} catch (e) {
		return {};
	}
};

BookwormCatalog.prototype._saveSelected = function (dir) {
	try {
		var cfg = this._readConfig();
		cfg.selected = dir;
		fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
	} catch (e) {
		this.logger.error('BOOKWORM-CATALOG: сохранение выбора: ' + e.message);
	}
};

BookwormCatalog.prototype._readCache = function () {
	try {
		var cache = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
		if (cache && Array.isArray(cache.plugins) && Array.isArray(cache.tree)) return cache;
	} catch (e) {
		// кэша ещё нет или он повреждён
	}
	return null;
};

BookwormCatalog.prototype._writeCache = function (cache) {
	try {
		fs.mkdirSync(CONFIG_DIR, { recursive: true });
		fs.writeFileSync(CACHE_FILE, JSON.stringify(cache), 'utf8');
	} catch (e) {
		this.logger.error('BOOKWORM-CATALOG: запись кэша: ' + e.message);
	}
};

BookwormCatalog.prototype._ensureCatalog = function (force) {
	var self = this;
	if (!force && self._catalog) return libQ.resolve(self._catalog);
	if (self._catalogPromise) return libQ.resolve(self._catalogPromise);

	self._catalogPromise = (async function () {
		var cache = self._readCache();
		var cacheAge = cache ? Date.now() - Number(cache.fetchedAt || 0) : Infinity;
		if (!force && cache && cacheAge < CACHE_TTL) {
			self._catalog = cache;
			return cache;
		}
		try {
			var fresh = await self._fetchCatalog();
			self._catalog = fresh;
			self._writeCache(fresh);
			return fresh;
		} catch (e) {
			if (cache && cacheAge < MAX_CACHE_AGE) {
				self.logger.error('BOOKWORM-CATALOG: не удалось обновить список, used cache: ' + e.message);
				self._catalog = cache;
				return cache;
			}
			throw e;
		} finally {
			self._catalogPromise = null;
		}
	})();
	return libQ.resolve(self._catalogPromise);
};

BookwormCatalog.prototype._fetchCatalog = async function () {
	var self = this;
	var treeRes = await self._fetch(TREE_URL, 25000);
	var tree = await treeRes.json();
	if (!tree || tree.truncated || !Array.isArray(tree.tree)) {
		throw new Error('GitHub вернул неполное дерево репозитория');
	}
	var packagePaths = tree.tree.filter(function (e) {
		return e && e.type === 'blob' && /^[^/]+\/package\.json$/.test(e.path);
	}).map(function (e) { return e.path; });
	if (!packagePaths.length) throw new Error('В репозитории не найдены плагины');

	var packages = await mapLimit(packagePaths, 8, async function (p) {
		try {
			var res = await self._fetch(RAW_BASE + encodePath(p), 20000);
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
		var dir = item.path.slice(0, item.path.length - '/package.json'.length);
		var os = Array.isArray(info.os) ? info.os : [];
		var archs = Array.isArray(info.architectures) ? info.architectures : [];
		if (os.length && os.indexOf('bookworm') === -1) return;
		if (archs.indexOf(arch) === -1) return;
		plugins.push({
			dir: dir,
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
		repo: REPO,
		branch: BRANCH,
		fetchedAt: Date.now(),
		arch: arch,
		os: 'bookworm',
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
			headers: { 'User-Agent': 'volumio-bookworm-catalog' }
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

BookwormCatalog.prototype._installed = function () {
	var result = {};
	try {
		var cfg = JSON.parse(fs.readFileSync('/data/configuration/plugins.json', 'utf8'));
		Object.keys(cfg).forEach(function (category) {
			var group = cfg[category];
			if (!group || typeof group !== 'object') return;
			Object.keys(group).forEach(function (name) {
				result[category + '/' + name] = true;
			});
		});
	} catch (e) {
		// список установленных недоступен — просто не помечаем
	}
	return result;
};

BookwormCatalog.prototype._buildUIConfig = function (catalog) {
	var plugins = (catalog && catalog.plugins) || [];
	var installed = this._installed();
	var cfg = this._readConfig();
	var options = plugins.map(function (p) {
		var categoryLabel = CATEGORY_LABELS[p.category] || p.category;
		var suffix = installed[p.category + '/' + p.name] ? ' — установлен' : '';
		return {
			value: p.dir,
			label: '[' + categoryLabel + '] ' + p.prettyName + ' ' + p.version + suffix
		};
	});
	var selected = null;
	for (var i = 0; i < options.length; i++) {
		if (options[i].value === cfg.selected) { selected = options[i]; break; }
	}
	if (!selected) selected = options[0] || null;

	var content = [];
	var sections = [];
	if (options.length) {
		content.push({
			id: 'plugin',
			type: 'select',
			element: 'select',
			label: 'Плагин',
			options: options,
			value: selected
		});
	}
	content.push({
		id: 'refreshCatalog',
		type: 'button',
		element: 'button',
		label: 'Обновить список',
		onClick: { type: 'plugin', endpoint: ENDPOINT, method: 'refreshCatalog' }
	});
	sections.push({
		id: 'catalog_install',
		element: 'section',
		label: 'Установка плагина',
		icon: 'fa-download',
		description: 'Официальные исходники Volumio Bookworm из GitHub (' + REPO + '). Показано ' +
			plugins.length + ' плагинов для архитектуры ' + (catalog.arch || '?') +
			'. Beta и stable здесь не разделяются. После установки плагин нужно включить в Installed Plugins.',
		onSave: { type: 'controller', endpoint: ENDPOINT, method: 'installSelected' },
		saveButton: { label: 'Установить', data: ['plugin'] },
		content: content
	});
	return {
		page: { label: 'Каталог плагинов', icon: 'fa-shopping-bag' },
		sections: sections
	};
};

BookwormCatalog.prototype._errorUIConfig = function (message) {
	return {
		page: { label: 'Каталог плагинов', icon: 'fa-shopping-bag' },
		sections: [{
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
		}]
	};
};

BookwormCatalog.prototype._installPlugin = async function (dir) {
	var self = this;
	var catalog = await self._ensureCatalog(false);
	var plugin = catalog.plugins.filter(function (p) { return p.dir === dir; })[0];
	if (!plugin) throw new Error('плагин не найден в каталоге');
	var installed = self._installed();
	if (installed[plugin.category + '/' + plugin.name]) {
		throw new Error('плагин уже установлен');
	}
	var root = path.join(TMP_ROOT, dir);
	var rootAbs = path.resolve(root);
	fs.rmSync(rootAbs, { recursive: true, force: true });
	fs.mkdirSync(rootAbs, { recursive: true });

	var entries = catalog.tree.filter(function (e) {
		return e.type === 'blob' && e.path.indexOf(dir + '/') === 0;
	});
	if (!entries.length) throw new Error('в репозитории нет файлов плагина ' + dir);
	self.logger.info('BOOKWORM-CATALOG: скачиваю ' + plugin.prettyName + ' (' + entries.length + ' файлов)');

	await mapLimit(entries, 8, async function (entry) {
		var rel = entry.path.slice(dir.length + 1);
		var dest = path.resolve(rootAbs, rel);
		if (dest.indexOf(rootAbs + path.sep) !== 0) throw new Error('недопустимый путь ' + entry.path);
		var res = await self._fetch(RAW_BASE + encodePath(entry.path), 20000);
		var data = Buffer.from(await res.arrayBuffer());
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, data);
		if ((entry.mode || '').slice(-3) === '755' || /\.sh$/i.test(rel)) {
			try { fs.chmodSync(dest, 0o755); } catch (e) {}
		}
	});
	self.logger.info('BOOKWORM-CATALOG: запускаю volumio plugin install');
	var result = await self._runInstall(rootAbs);
	fs.rmSync(rootAbs, { recursive: true, force: true });
	return { prettyName: plugin.prettyName, log: result.log, plugin: plugin };
};

BookwormCatalog.prototype._runInstall = function (cwd) {
	var self = this;
	return new Promise(function (resolve, reject) {
		var volumioCmd = fs.existsSync('/usr/local/bin/volumio') ? '/usr/local/bin/volumio' : 'volumio';
		var childProc = child.spawn(volumioCmd, ['plugin', 'install'], {
			cwd: cwd,
			env: process.env
		});
		var log = '';
		var finished = false;
		var timer = setTimeout(function () {
			if (finished) return;
			finished = true;
			try { childProc.kill('SIGTERM'); } catch (e) {}
			reject(new Error('таймаут установки (15 минут)'));
		}, 15 * 60 * 1000);

		function append(data) {
			if (log.length < 200000) log += data.toString();
		}
		childProc.stdout.on('data', append);
		childProc.stderr.on('data', append);
		childProc.stdin.on('error', function () {});
		childProc.on('error', function (e) {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			reject(e);
		});
		childProc.on('close', function (code) {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			try { fs.writeFileSync('/tmp/bookworm-catalog-install.log', log, 'utf8'); } catch (e) {}
			if (code === 0) resolve({ log: log });
			else reject(new Error('volumio plugin install завершился с кодом ' + code + '; лог: /tmp/bookworm-catalog-install.log'));
		});
		// volumio plugin install спрашивает подтверждение в inquirer.
		childProc.stdin.write('y\n');
		childProc.stdin.end();
	});
};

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
