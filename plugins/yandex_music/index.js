'use strict';

var libQ = require('kew');
var fs=require('fs-extra');
var config = new (require('v-conf'))();
var exec = require('child_process').exec;
var execSync = require('child_process').execSync;
var clientApi = require('yandex-music-client').YandexMusicClient;
var querystring = require('querystring');
var axios = require('axios');
var NodeCache = require('node-cache');
var getToken = require('./token.js');
var getTrackUrl = require('./track.js');
var playlist = require('./playlist.js');
var proxy = require('./proxy.js');
var Quality = require('./quality.js');
var StreamInfo = require('./stream-info.js');
var favorites = require('./favorites.js');
var pages = require('./pages.js');
var PluginUpdater = require('./plugin-update');
var Bookmarks = require('./bookmarks.js');
var DiagnosticLog = require('./diagnostic-log.js');
var nodePath = require('path');
var util = require('util');

module.exports = yandexMusic;

// Сколько элементов показывать в каждой секции корневого каталога.
// Раньше лендинг Яндекса отдавал только четыре позиции — это выглядело как
// обрезанный каталог; теперь секции наполняются полными выборками API.
var ROOT_SECTION_LIMIT = 30;
var ROOT_ARTIST_LIMIT = 30;

// Настоящая песня Яндекса в ответе Volumio. Служебные строки (например,
// «Продолжить книгу») тоже имеют type song, но ведут не на yandex_music/track.
function isYandexTrackItem(item) {
    return !!(item && item.type === 'song' && typeof item.uri === 'string' &&
        item.uri.indexOf('yandex_music/track/') === 0);
}

function yandexTrackIdFromItem(item) {
    return String(item.uri).slice('yandex_music/track/'.length).split(/[?#]/)[0];
}

// В плоском ответе поиска заголовки разделов — такие же элементы списка.
// Если в разделе не осталось треков, его заголовок не должен висеть пустым.
function withoutEmptyTitleSections(items) {
    var result = [];
    var pendingTitle = null;
    items.forEach(function (item) {
        if (item && item.type === 'title') {
            pendingTitle = item;
            return;
        }
        if (pendingTitle) {
            result.push(pendingTitle);
            pendingTitle = null;
        }
        result.push(item);
    });
    return result;
}

function yandexMusic(context) {
    var self = this;

    self.context = context;
    self.commandRouter = self.context.coreCommand;
    self._diagnostics = new DiagnosticLog({
        file: '/data/configuration/music_service/yandex_music/diagnostic.log',
        process: process
    });
    self.logger = self._diagnostics.wrapLogger(self.context.logger);
    self.configManager = self.context.configManager;
    self._updater = PluginUpdater.createUpdater({
        repo: 'RAV62/volumio',
        repoPath: 'plugins/yandex_music',
        branch: 'main',
        root: __dirname,
        logger: self.logger,
        userAgent: 'YandexMusicVolumio/0.4.4',
        skipFiles: ['config.json', '.gitignore', '.gitattributes'],
        // Пользовательский конфиг и крупные скриншоты не тянем из git.
        // Иконки разделов — часть релиза, их обновляем как бинарные файлы.
        skipPrefixes: ['screenshots/'],
        binaryPrefixes: ['icons/', 'yandex_music.png'],
        optionalPrefixes: ['yandex_music.png'],
        // install.sh оригинального плагина только печатает plugininstallend;
        // зависимости обновятся при обычной установке/переустановке.
        runInstall: false,
        restart: true,
        restartDelay: 5000
    });

    // We use a caching manager to speed up the presentation of root page
    self.browseCache = new NodeCache({ stdTTL: 3600, checkperiod: 120 });

    self.titles = {};
    self.playlists = {};
    self.current_track = false;
    self.positionAtPrefetch = -1;
    self.quality = Quality.QUALITY_AUTO;
    self._streamToTrack = {};
    self._streamQuality = {};
    self._streamInfo = {};
    self._streamProbeSeq = {};
    self._likedSets = null;
    self._likedSetsAt = 0;
    // Снимок каталога «Моей Волны» нужен только для списка переключателей
    // в настройках. Он не заменяет свежую загрузку самой страницы.
    self._waveCatalog = null;
    self._likedArtists = [];
    self._likedRows = null;
    self._likedRowsStale = false;
    self._favoritesData = null;
    self._favoritesDataAt = 0;
    self._currentBrowseUri = null;
    self._favouriteHook = null;
    self._bookState = Bookmarks.emptyState();
    self._bookStatePath = '/data/configuration/music_service/yandex_music/book_state.json';
    self._bookMarkTimer = null;
    self._bookSeekSeq = 0;

    self.proxy = new proxy(self.logger);
}

yandexMusic.prototype.onVolumioStart = function()
{
    var self = this;
    var configFile = self.commandRouter.pluginManager.getConfigurationFile(this.context,'config.json');
    self.config = new (require('v-conf'))();
    self.config.loadFile(configFile);
    self._diagnostics.setFile(nodePath.join(nodePath.dirname(configFile), 'diagnostic.log'));
    self._diagnostics.setSecret(self.config.get('token'));
    self._diagnostics.setEnabled(DiagnosticLog.truthy(self.config.get('diagnostic_log')));
    self._bookStatePath = nodePath.join(nodePath.dirname(configFile), 'book_state.json');
    self._bookState = Bookmarks.readState(self._bookStatePath, self.logger);
    self.loadI18n();

    self.titles['user:onyourwave'] = self.getI18n('MY_WAVE');

    return libQ.resolve();
}

yandexMusic.prototype.onStart = function() {
    var self = this;

    if (self._diagnostics) {
        self._diagnostics.attachProcessHooks();
        self._diagnostics.info('plugin onStart');
    }
    self.addToBrowseSources();
    self.mpdPlugin = self.commandRouter.pluginManager.getPlugin('music_service', 'mpd');

    self.commandRouter.addCallback('volumioPushState', self.onPushState.bind(self));

    self.initClient();

    // Прокси теперь нужен не только для FLAC, но и для режима auto:
    // он слушает только 127.0.0.1 и не зависит от выбранного качества.
    self.quality = Quality.normalizeQuality(self.config.get('quality'), self.config.get('hq'));
    self.proxy.start();
    self._installFavouriteHook();
    self._updater.startAutoCheck();
    self._startBookMarkTimer();

    return libQ.resolve();
};

yandexMusic.prototype.onStop = function() {
    var self = this;

    if (self._diagnostics) {
        self._diagnostics.info('plugin onStop');
        self._diagnostics.detachProcessHooks();
    }
    self._uninstallFavouriteHook();
    self._updater.stopAutoCheck();
    self._stopBookMarkTimer();
    self._currentBrowseUri = null;
    self.removeFromBrowseSources();

    self.proxy.stop();

    return libQ.resolve();
};

yandexMusic.prototype.loadI18n = function () {
    var self = this;
    try {
        var language_code = this.commandRouter.sharedVars.get('language_code');
        self.i18n=fs.readJsonSync(__dirname+'/i18n/strings_'+language_code+".json");
    } catch(e) {
        self.i18n=fs.readJsonSync(__dirname+'/i18n/strings_en.json');
    }
    self.i18nDefaults=fs.readJsonSync(__dirname+'/i18n/strings_en.json');
};

yandexMusic.prototype.getI18n = function (key) {
    var self = this;
    if (key.indexOf('.') > 0) {
        var mainKey = key.split('.')[0];
        var secKey = key.split('.')[1];
        if (self.i18n[mainKey][secKey] !== undefined) {
            return self.i18n[mainKey][secKey];
        } else {
            return self.i18nDefaults[mainKey][secKey];
        }
    } else {
        if (self.i18n[key] !== undefined) {
            return self.i18n[key];
        } else {
            return self.i18nDefaults[key];
        }
    }
};

yandexMusic.prototype.initClient = function() {
    var self = this;

    if (self._diagnostics) {
        self._diagnostics.setSecret(self.config.get('token'));
    }
    self.uid = undefined;
    self.playlists = {};
    self.browseCache.del('root');
    self._invalidateLikedSets();
    self._likedArtists = [];

    self.client = new clientApi({
        BASE: 'https://api.music.yandex.net:443',
        HEADERS: {
            'Authorization': 'OAuth ' + self.config.get('token', 'none'),
            'Accept-Language': self.commandRouter.sharedVars.get('language_code'),
            'X-Yandex-Music-Client': 'YandexMusicDesktopAppWindows/5.25.1',
        }
    });

    self.checkUid();
};

yandexMusic.prototype.checkUid = function() {
    var defer = libQ.defer();
    var self = this;

    if (self.uid === undefined) {
        self.client.account.getAccountStatus().then(function (resp) {
            self.uid = resp.result.account.uid;
            defer.resolve(self.uid);
        }).catch(function (err) {
            if (err && err.status == 401) {
                // Invalid token
                self.uid = false;
                defer.resolve(self.uid);
            } else {
                // Network problem
                defer.reject(new Error());
            }
        });
    } else {
        defer.resolve(self.uid);
    }

    return defer.promise;
};

// Configuration Methods -----------------------------------------------------------------------------

yandexMusic.prototype.getUIConfig = function() {
    var defer = libQ.defer();
    var self = this;

    var lang_code = this.commandRouter.sharedVars.get('language_code');

    self.commandRouter.i18nJson(__dirname+'/i18n/strings_'+lang_code+'.json',
        __dirname+'/i18n/strings_en.json',
        __dirname + '/UIConfig.json')
        .then(function(uiconf)
        {
            // Список станций берём у Яндекса, чтобы в настройках были именно
            // актуальные названия. Без сети/входа настройки всё равно
            // открываются: останутся переключатели групп.
            self._waveCatalogForSettings().then(function(catalog) {
            var token = self.config.get('token', 'none');
            if (!token || token == 'none') {
                uiconf.sections[0].content[0].value.value = 1;
                uiconf.sections[0].content[1].value = self.config.get('password', '');
            } else {
                uiconf.sections[0].content[0].value.value = 2;
                uiconf.sections[0].content[0].hidden = true;
                uiconf.sections[0].content[1].hidden = true;
                uiconf.sections[0].content[2].hidden = true;
                // Сам токен никогда не отправляем в WebUI: он даёт полный
                // доступ к музыке пользователя. Показываем только статус.
                uiconf.sections[0].content[3].hidden = true;
                uiconf.sections[0].content[3].value = '';
                uiconf.sections[0].description = self.getI18n('ACCOUNT_CONNECTED');
                uiconf.sections[0].saveButton.label = self.getI18n('LOGOUT');
                uiconf.sections[0].onSave.method = 'accountLogout';
            }
            uiconf.sections[1].content[0].value.value = self.quality;
            uiconf.sections[1].content[0].value.label = self.getI18n('QUALITY_' + self.quality.toUpperCase());
            uiconf.sections.push(self._sectionsUIConfig());
            self._waveFiltersUIConfig(catalog).forEach(function(section) {
                uiconf.sections.push(section);
            });
            uiconf.sections.push({
                id: 'yandex_music_updates',
                label: self.getI18n('UPDATES'),
                icon: 'fa-refresh',
                description: self._updatesDescription(),
                content: [
                    {
                        id: 'checkUpdates',
                        type: 'button',
                        element: 'button',
                        label: self.getI18n('CHECK_UPDATES'),
                        onClick: { type: 'plugin', endpoint: 'music_service/yandex_music', method: 'checkForUpdate' }
                    },
                    {
                        id: 'updateRestart',
                        type: 'button',
                        element: 'button',
                        label: self.getI18n('UPDATE_RESTART'),
                        onClick: { type: 'plugin', endpoint: 'music_service/yandex_music', method: 'updateAndRestart' }
                    }
                ]
            });
            uiconf.sections.push(self._diagnosticsUIConfig());
            defer.resolve(uiconf);
            }).catch(function() {
                defer.reject(new Error());
            });
        })
        .fail(function()
        {
            defer.reject(new Error());
        });

    return defer.promise;
};

yandexMusic.prototype._sectionVisible = function(id) {
    if (!this.config || typeof this.config.get !== 'function') {
        return true;
    }
    return pages.sectionVisible(this.config.get(pages.sectionSetting(id)));
};

yandexMusic.prototype._sectionsUIConfig = function() {
    var self = this;
    return {
        id: 'yandex_music_sections',
        element: 'section',
        label: self.getI18n('SECTIONS'),
        icon: 'fa-list',
        description: self.getI18n('SECTIONS_TIP'),
        onSave: {
            type: 'controller',
            endpoint: 'music_service/yandex_music',
            method: 'configSectionsSave'
        },
        saveButton: {
            label: self.getI18n('SAVE'),
            data: pages.ROOT_PAGES.map(function (page) {
                return pages.sectionSetting(page.id);
            })
        },
        content: pages.ROOT_PAGES.map(function (page) {
            return {
                id: pages.sectionSetting(page.id),
                type: 'boolean',
                element: 'switch',
                label: self.getI18n(page.titleKey),
                value: self._sectionVisible(page.id)
            };
        })
    };
};

yandexMusic.prototype._diagnosticLogPath = function() {
    return this._diagnostics && this._diagnostics.file ?
        this._diagnostics.file : '/data/configuration/music_service/yandex_music/diagnostic.log';
};

yandexMusic.prototype._diagnosticsEnabled = function() {
    return !!(this.config && DiagnosticLog.truthy(this.config.get('diagnostic_log')));
};

yandexMusic.prototype._diagnosticsUIConfig = function() {
    var self = this;
    return {
        id: 'yandex_music_diagnostics',
        element: 'section',
        label: self.getI18n('DIAGNOSTICS'),
        icon: 'fa-file-text-o',
        description: self.getI18n('DIAGNOSTIC_LOG_TIP') + '\n' + self._diagnosticLogPath(),
        onSave: {
            type: 'controller',
            endpoint: 'music_service/yandex_music',
            method: 'configDiagnosticsSave'
        },
        saveButton: {
            label: self.getI18n('SAVE'),
            data: ['diagnostic_log']
        },
        content: [{
            id: 'diagnostic_log',
            type: 'boolean',
            element: 'switch',
            label: self.getI18n('DIAGNOSTIC_LOG'),
            value: self._diagnosticsEnabled()
        }]
    };
};

yandexMusic.prototype._waveCatalogForSettings = function() {
    var self = this;
    var fallback = self._waveCatalog || null;
    if (!self.client || !self.client.request ||
        typeof self.client.request.request !== 'function') {
        return Promise.resolve(fallback);
    }
    var request = Promise.resolve().then(function() {
        return self._fetchPageBlock('/landing-blocks/waves');
    }).then(function(raw) {
        var catalog = pages.waveCatalog(raw);
        if (!catalog.length) {
            return fallback;
        }
        self._waveCatalog = catalog;
        return catalog;
    }).catch(function() {
        return fallback;
    });
    // Настройки не должны зависать из-за медленного Яндекса.
    var timeout = new Promise(function(resolve) {
        var timer = setTimeout(function() { resolve(fallback); }, 4000);
        if (timer && typeof timer.unref === 'function') {
            timer.unref();
        }
    });
    return Promise.race([request, timeout]);
};

yandexMusic.prototype._waveGroupVisible = function(id) {
    if (!this.config || typeof this.config.get !== 'function') {
        return true;
    }
    return pages.sectionVisible(this.config.get(pages.waveGroupSetting(id)));
};

yandexMusic.prototype._waveVisible = function(stationId) {
    if (!this.config || typeof this.config.get !== 'function') {
        return true;
    }
    return pages.sectionVisible(this.config.get(pages.waveSetting(stationId)));
};

yandexMusic.prototype._waveGroupLabel = function(group) {
    var key = pages.WAVE_TITLES[group.id];
    return key ? this.getI18n(key) : (group.title || this.getI18n('MY_WAVE'));
};

yandexMusic.prototype._waveFiltersUIConfig = function(catalog) {
    var self = this;
    var groups = (Array.isArray(catalog) && catalog.length) ? catalog : Object.keys(pages.WAVE_TITLES).map(function(id) {
        return { id: id, title: '', items: [] };
    });
    var onSave = {
        type: 'controller',
        endpoint: 'music_service/yandex_music',
        method: 'configWavesSave'
    };
    var saveLabel = function() { return self.getI18n('SAVE'); };
    var showPrefix = function() { return self.getI18n('WAVE_FILTER_SHOW'); };
    var sections = [{
        id: 'yandex_music_wave_groups',
        element: 'section',
        label: self.getI18n('WAVE_FILTER_GROUPS'),
        icon: 'fa-sliders',
        description: self.getI18n('WAVE_FILTER_TIP'),
        onSave: onSave,
        saveButton: {
            label: saveLabel(),
            data: groups.map(function(group) { return pages.waveGroupSetting(group.id); })
        },
        content: groups.map(function(group) {
            return {
                id: pages.waveGroupSetting(group.id),
                type: 'boolean',
                element: 'switch',
                label: showPrefix() + self._waveGroupLabel(group),
                value: self._waveGroupVisible(group.id)
            };
        })
    }];
    if (!catalog || !catalog.length) {
        sections[0].content.push({
            id: 'yandex_music_wave_list_missing',
            type: 'text',
            element: 'text',
            label: self.getI18n('WAVE_FILTER_NO_LIST')
        });
    }
    groups.forEach(function(group) {
        if (!group.items || !group.items.length) {
            return;
        }
        sections.push({
            id: 'yandex_music_wave_items_' + pages.waveKey(group.id),
            element: 'section',
            label: self.getI18n('WAVE_FILTER_GROUP_TITLE') + ' ' + self._waveGroupLabel(group),
            icon: 'fa-music',
            description: self.getI18n('WAVE_FILTER_GROUP_TIP'),
            onSave: onSave,
            saveButton: {
                label: saveLabel(),
                data: group.items.map(function(item) { return pages.waveSetting(item.id); })
            },
            content: group.items.map(function(item) {
                return {
                    id: pages.waveSetting(item.id),
                    type: 'boolean',
                    element: 'switch',
                    label: item.title,
                    value: self._waveVisible(item.id)
                };
            })
        });
    });
    return sections;
};

yandexMusic.prototype.getConfigurationFiles = function() {
    return ['config.json'];
}

yandexMusic.prototype.setUIConfig = function(data) {
};

yandexMusic.prototype.getConf = function(varName) {
};

yandexMusic.prototype.setConf = function(varName, varValue) {
};

yandexMusic.prototype.accountLogin = function(data) {
    var self = this;
    var defer = libQ.defer();

    getToken(data, self.logger).then(function (token) {
        self.config.set('token', token);
        self.commandRouter.pushToastMessage('success', self.getI18n('YAM_ACCOUNT'), self.getI18n('LOGIN_SUCCESSFUL'));
        self.initClient();

        var config = self.getUIConfig();
        config.then(function(conf) {
            self.commandRouter.broadcastMessage('pushUiConfig', conf);
        });

        defer.resolve();
    }).fail(function (err) {
        var err_msg;
        if (err instanceof Error && err.message == 'no_username') {
            err_msg = self.getI18n('LOGIN_FAILED_NO_USERNAME');
        } else if (err instanceof Error && err.message == 'account_not_found') {
            err_msg = self.getI18n('LOGIN_FAILED_INVALID_ACCOUNT');
        } else if (err instanceof Error && err.message == 'redirect_url') {
            err_msg = self.getI18n('LOGIN_FAILED_REDIRECT_NOT_SUPPORTED');
        } else if (err instanceof Error && err.message == 'password_not_matched') {
            err_msg = self.getI18n('LOGIN_FAILED_INVALID_PASSWORD');
        } else if (err instanceof Error && err.message == 'invalid_token') {
            err_msg = self.getI18n('LOGIN_FAILED_INVALID_TOKEN');
        } else {
            err_msg = self.getI18n('LOGIN_FAILED');
        }
        self.commandRouter.pushToastMessage('error', self.getI18n('YAM_ACCOUNT'), err_msg);
        self.logger.error('Unable to login, getToken failed: ', err);
        defer.resolve();
    });

    return defer.promise;
};

yandexMusic.prototype.accountLogout = function(data) {
    var self = this;

    self.config.set('token', 'none');
    self.commandRouter.pushToastMessage('success', self.getI18n('YAM_ACCOUNT'), self.getI18n('LOGOUT_SUCCESSFUL'));
    self.initClient();

    var config = self.getUIConfig();
    config.then(function(conf) {
        self.commandRouter.broadcastMessage('pushUiConfig', conf);
    });

    return libQ.resolve();
};

yandexMusic.prototype.configPlaybackSave = function(data) {
    var self = this;
    var requested = data && data.quality;
    var raw = (requested && typeof requested === 'object') ? requested.value : requested;
    var quality = Quality.VALID_QUALITIES.indexOf(raw) !== -1 ? raw : self.quality;

    self.quality = quality;
    self.config.set('quality', quality);
    // Оставляем старый ключ синхронизированным для отката на 0.1.x:
    // там hq=true — FLAC, hq=false — максимум MP3.
    self.config.set('hq', quality === Quality.QUALITY_AUTO || quality === Quality.QUALITY_FLAC);
    self.commandRouter.pushToastMessage('success', self.getI18n('PLAYBACK'), self.getI18n('PLAYBACK_UPDATED'));
    // Смена качества меняет состав списков в строгом FLAC: обновляем
    // открытую страницу, чтобы неподходящие треки не остались на экране.
    self._refreshCurrentPage();

    return libQ.resolve();
};

yandexMusic.prototype.configSectionsSave = function(data) {
    var self = this;
    pages.ROOT_PAGES.forEach(function (page) {
        var key = pages.sectionSetting(page.id);
        if (!data || data[key] === undefined) {
            return;
        }
        var value = data[key];
        self.config.set(key, value === true || value === 'true' || value === 1 || value === '1');
    });
    // Главная кэшируется на час: без сброса скрытая папка оставалась бы
    // в списке до перезапуска, а включённая — не появлялась.
    self.browseCache.del('root');
    self.commandRouter.pushToastMessage('success', self.getI18n('YM'), self.getI18n('SECTIONS_SAVED'));
    self._refreshCurrentPage();
    return libQ.resolve();
};

yandexMusic.prototype.configDiagnosticsSave = function(data) {
    var self = this;
    var enabled = !!(data && DiagnosticLog.truthy(data.diagnostic_log));
    self.config.set('diagnostic_log', enabled);
    if (self._diagnostics) {
        self._diagnostics.setEnabled(enabled);
    }
    self.commandRouter.pushToastMessage('success', self.getI18n('DIAGNOSTICS'),
        self.getI18n(enabled ? 'DIAGNOSTIC_LOG_ENABLED' : 'DIAGNOSTIC_LOG_DISABLED'));
    return libQ.resolve();
};

yandexMusic.prototype.configWavesSave = function(data) {
    var self = this;
    Object.keys(data || {}).forEach(function(key) {
        if (!/^show_wave_(group_)?[A-Za-z0-9_-]+$/.test(key)) {
            return;
        }
        var value = data[key];
        self.config.set(key, value === true || value === 'true' || value === 1 || value === '1');
    });
    self.commandRouter.pushToastMessage('success', self.getI18n('YM'), self.getI18n('WAVE_FILTERS_SAVED'));
    self._refreshCurrentPage();
    return libQ.resolve();
};

// Обновление форка из RAV62/volumio через общий plugin-update. В отличие от
// оригинального плагина, здесь есть проверка версии и откат при ошибке.
yandexMusic.prototype._pluginVersion = function() {
    try {
        return String(require('./package.json').version);
    } catch (e) {
        return '0.0.0';
    }
};

yandexMusic.prototype._updatesDescription = function() {
    return 'Установлена версия ' + this._pluginVersion() +
        '. Обновление берётся из RAV62/volumio (ветка main) с проверкой SHA и откатом.';
};

yandexMusic.prototype._pushUIConfig = function() {
    var self = this;
    return self.getUIConfig().then(function(conf) {
        return self.commandRouter.broadcastMessage('pushUiConfig', conf);
    });
};

yandexMusic.prototype.checkForUpdate = function() {
    var self = this;
    var defer = libQ.defer();
    var localVersion = self._pluginVersion();
    self.logger.info('YANDEX_MUSIC: checkForUpdate, local ' + localVersion);
    self.commandRouter.pushToastMessage('info', self.getI18n('YM'), self.getI18n('CHECKING_UPDATES'));
    self._updater.checkForUpdate(function(err, info) {
        if (err) {
            self.logger.error('YANDEX_MUSIC: checkForUpdate failed: ' + (err.message || err));
            self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
                self.getI18n('CHECK_UPDATES_FAILED') + ': ' + (err.message || err));
            defer.resolve();
            return;
        }
        var remoteVersion = info.remoteVersion;
        var cmp = PluginUpdater.compareVersions(remoteVersion, localVersion);
        if (cmp > 0) {
            self.commandRouter.pushToastMessage('success', self.getI18n('YM'),
                self.getI18n('UPDATE_AVAILABLE') + ': ' + remoteVersion + ' (' + localVersion + ').');
        } else if (cmp === 0) {
            self.commandRouter.pushToastMessage('success', self.getI18n('YM'),
                self.getI18n('NO_UPDATES') + ': ' + localVersion + '.');
        } else {
            self.commandRouter.pushToastMessage('success', self.getI18n('YM'),
                self.getI18n('REMOTE_OLDER') + ': ' + remoteVersion + ', ' + localVersion + '.');
        }
        self._pushUIConfig();
        defer.resolve();
    });
    return defer.promise;
};

yandexMusic.prototype.updateAndRestart = function() {
    var self = this;
    var defer = libQ.defer();
    var localVersion = self._pluginVersion();
    self.logger.info('YANDEX_MUSIC: updateAndRestart requested, local ' + localVersion);
    self.commandRouter.pushToastMessage('info', self.getI18n('YM'), self.getI18n('UPDATING'));
    self._updater.update(function(err, result) {
        if (err) {
            self.logger.error('YANDEX_MUSIC: updateAndRestart failed: ' + (err.message || err));
            self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
                self.getI18n('UPDATE_FAILED') + ': ' + (err.message || err));
            defer.resolve();
            return;
        }
        if (!result.updated) {
            self.commandRouter.pushToastMessage('success', self.getI18n('YM'),
                self.getI18n('NO_UPDATES') + ': ' + localVersion + '.');
            defer.resolve();
            return;
        }
        self.commandRouter.pushToastMessage('success', self.getI18n('YM'),
            self.getI18n('UPDATE_INSTALLED') + ': ' + result.version + '.');
        defer.resolve();
    });
    return defer.promise;
};

// Playback Controls ---------------------------------------------------------------------------------------

yandexMusic.prototype.addToBrowseSources = function () {
    var data = {
        name: this.getI18n('YM'),
        uri: 'yandex_music',
        plugin_type: 'music_service',
        plugin_name: 'yandex_music',
        albumart: '/albumart?sourceicon=music_service/yandex_music/yandex_music.png'
    };
    this.commandRouter.volumioAddToBrowseSources(data);
};

yandexMusic.prototype.removeFromBrowseSources = function () {

    this.commandRouter.volumioRemoveToBrowseSources(this.getI18n('YM'));
};

// Строгий FLAC: в списках оставляем только треки, которые Яндекс реально
// отдаёт без потерь. Наличие проверяется одним пакетным запросом на порцию,
// а не по метаданным: поля lossless у трека в листингах нет. Если проверить
// не удалось, трек считается неподходящим — показывать его как FLAC нельзя.
yandexMusic.prototype._isFlacOnly = function () {
    return this.quality === Quality.QUALITY_FLAC;
};

yandexMusic.prototype._probeLosslessIds = function (items, label) {
    var self = this;
    var ids = items.map(function (item) {
        return yandexTrackIdFromItem(item);
    });
    return Promise.resolve().then(function () {
        return getTrackUrl.getLosslessTrackIds(self.client, ids, self.logger);
    }).then(function (available) {
        var map = Object.create(null);
        (Array.isArray(available) ? available : []).forEach(function (id) {
            map[String(id)] = true;
        });
        return map;
    }, function (err) {
        if (self.logger && typeof self.logger.warn === 'function') {
            self.logger.warn('YANDEX_MUSIC: не удалось проверить FLAC' +
                (label ? ' (' + label + ')' : '') + ': ' +
                (err && err.message ? err.message : err));
        }
        return Object.create(null);
    });
};

yandexMusic.prototype._filterFlacItems = function (items, label) {
    var self = this;
    if (!self._isFlacOnly() || !Array.isArray(items)) {
        return Promise.resolve(items);
    }
    var targets = items.filter(isYandexTrackItem);
    if (!targets.length) {
        return Promise.resolve(items);
    }
    return self._probeLosslessIds(targets, label).then(function (available) {
        return items.filter(function (item) {
            return !isYandexTrackItem(item) ||
                !!available[getTrackUrl.trackKey(yandexTrackIdFromItem(item))];
        });
    });
};

yandexMusic.prototype._filterFlacResponse = function (response, label) {
    var self = this;
    if (!self._isFlacOnly() || !response) {
        return Promise.resolve(response);
    }
    var containers = [];
    var flat = false;
    if (response.navigation && Array.isArray(response.navigation.lists)) {
        response.navigation.lists.forEach(function (list) {
            if (list && Array.isArray(list.items)) {
                containers.push(list);
            }
        });
    } else if (Array.isArray(response.items)) {
        // Плоский ответ поиска (_search): items без navigation.lists.
        flat = true;
        containers.push(response);
    }
    var targets = [];
    containers.forEach(function (list) {
        targets = targets.concat(list.items.filter(isYandexTrackItem));
    });
    if (!targets.length) {
        return Promise.resolve(response);
    }
    return self._probeLosslessIds(targets, label).then(function (available) {
        containers.forEach(function (list) {
            list.items = list.items.filter(function (item) {
                return !isYandexTrackItem(item) ||
                    !!available[getTrackUrl.trackKey(yandexTrackIdFromItem(item))];
            });
        });
        if (flat) {
            response.items = withoutEmptyTitleSections(response.items);
        }
        return response;
    });
};

yandexMusic.prototype.handleBrowseUri = function (curUri) {
    var self = this;

    var response;
    var uriParts = curUri.split('/');
    self._currentBrowseUri = curUri.startsWith('yandex_music') ? curUri : null;

    if (curUri.startsWith('yandex_music')) {
        if (curUri == 'yandex_music') {
            response = self.browseRoot();
        } else if (curUri == 'yandex_music/myplaylists') {
            response = self.browseMyPlaylists();
        } else if (curUri.startsWith('yandex_music/page/')) {
            response = self.browsePage(uriParts[2].split(/[?#]/)[0]);
        } else if (curUri.startsWith('yandex_music/radio/')) {
            response = self.browseRadio(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/playlist/')) {
            response = self.browsePlaylist(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/artist/')) {
            response = self.browseArtist(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/album/')) {
            response = self.browseAlbum(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/book/')) {
            response = self.browseAlbum(uriParts[2].split(/[?#]/)[0]);
        } else {
            response = libQ.reject();
        }
    } else {
        response = libQ.reject();
    }

    if (!response || typeof response.then !== 'function') {
        return response;
    }
    return response.then(function (result) {
        return self._filterFlacResponse(result, curUri);
    });
};

yandexMusic.prototype.browseRoot = function () {
    var self = this;
    var defer = libQ.defer();

    self.checkUid().then(function (uid) {
        if (!self.uid) {
            var response = {
                navigation: {
                    lists: [
                        {
                            "availableListViews": ["list"],
                            "type": "title",
                            "title": self.getI18n('USERNAME_TIP'),
                            "items": []
                        },
                    ]
                }
            };
            defer.resolve(response);
        } else {
            self.browseCache.get('root', function(err, value){
                if (!err) {
                    // Root has not been cached yet
                    if (value == undefined) {
                        self.listRoot().then( (data) => {
                            // Set root cache
                            self.browseCache.set('root', data);
                            defer.resolve(data);
                        });
                    } else {
                        // Cached Root
                        defer.resolve(value);
                    }
                } else {
                    defer.reject(new Error(err));
                }
            });
        }
    }).fail(function (err) {
        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": ["list"],
                        "type": "title",
                        "title": self.getI18n('NETWORK_ERROR'),
                        "items": []
                    },
                ]
            }
        };
        defer.resolve(response);
    });

    return defer.promise;
};

yandexMusic.prototype._invalidateLikedSets = function () {
    this._likedSets = null;
    this._likedSetsAt = 0;
    this._likedRows = null;
    this._likedRowsStale = false;
    this._favoritesData = null;
    this._favoritesDataAt = 0;
};

// Отметки «сердечко» из личной коллекции Яндекса. GET-списки лайков не
// содержат названий у альбомов, поэтому нам нужны именно множества id.
yandexMusic.prototype._getLikedSets = function (force) {
    var self = this;
    var now = Date.now();
    if (!force && self._likedSets && !self._likedRowsStale && (now - (self._likedSetsAt || 0)) < 30000) {
        return Promise.resolve(self._likedSets);
    }
    return Promise.resolve(self.checkUid()).then(function (uid) {
        if (!uid) {
            return favorites.emptySets();
        }
        var types = ['tracks', 'albums', 'artists', 'playlists'];
        return Promise.all(types.map(function (type) {
            return self.client.request.request({
                method: 'GET',
                url: '/users/{userId}/likes/' + type,
                path: { userId: uid }
            });
        })).then(function (responses) {
            var sets = favorites.emptySets();
            var rows = {};
            types.forEach(function (type, index) {
                sets[type] = favorites.parseLiked(type, responses[index].result);
                rows[type] = favorites.likedRows(type, responses[index].result);
            });
            self._likedArtists = rows.artists.map(function (row) { return row.artist || row; });
            self._likedSets = sets;
            self._likedSetsAt = Date.now();
            self._likedRows = rows;
            self._likedRowsStale = false;
            self._favoritesData = null;
            self._favoritesDataAt = 0;
            return sets;
        });
    }).catch(function (err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: не удалось получить избранное: ' +
                (err && err.message ? err.message : err));
        }
        return self._likedSets || favorites.emptySets();
    });
};

// Полные объекты для страницы «Избранное». Лайки треков и альбомов
// возвращают только id, поэтому подгружаем их пакетами и раскладываем
// музыкальные релизы, книги и подкасты по отдельным подразделам.
yandexMusic.prototype._getFavorites = function (force) {
    var self = this;
    if (!force && self._favoritesData && (Date.now() - (self._favoritesDataAt || 0)) < 30000) {
        return Promise.resolve(self._favoritesData);
    }
    var chunk = function (items, size) {
        var chunks = [];
        for (var i = 0; i < items.length; i += size) {
            chunks.push(items.slice(i, i + size));
        }
        return chunks;
    };
    var warn = function (label, err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: избранное, ' + label + ': ' +
                (err && err.message ? err.message : err));
        }
    };
    return Promise.resolve(self._getLikedSets(force)).then(function () {
        var rows = self._likedRows || {};
        var trackRefs = favorites.likedTrackRefs(rows.tracks);
        var albumIds = favorites.likedAlbumRefs(rows.albums);
        var trackIds = trackRefs.map(function (ref) {
            return ref.albumId ? ref.id + ':' + ref.albumId : ref.id;
        });
        var safeRequest = function (factory, label) {
            return Promise.resolve().then(factory).then(function (resp) {
                return (resp && resp.result) || [];
            }, function (err) {
                warn(label, err);
                return [];
            });
        };
        var trackRequests = chunk(trackIds, 100).map(function (ids) {
            return safeRequest(function () {
                return self.client.tracks.getTracks({
                    'track_ids': ids.join(','),
                    'with_positions': false
                });
            }, 'треки');
        });
        var albumRequests = chunk(albumIds, 100).map(function (ids) {
            return safeRequest(function () {
                return self.client.albums.getAlbumsByIds({ 'album-ids': ids.join(',') });
            }, 'альбомы');
        });
        return Promise.all([Promise.all(trackRequests), Promise.all(albumRequests)]).then(function (results) {
            var fullTracks = [];
            var fullAlbums = [];
            results[0].forEach(function (part) {
                if (Array.isArray(part)) {
                    fullTracks = fullTracks.concat(part);
                }
            });
            results[1].forEach(function (part) {
                if (Array.isArray(part)) {
                    fullAlbums = fullAlbums.concat(part);
                }
            });
            var tracksById = {};
            fullTracks.forEach(function (track) {
                if (track && track.id !== undefined && track.id !== null) {
                    tracksById[String(track.id)] = track;
                }
            });
            var albumsById = {};
            fullAlbums.forEach(function (album) {
                if (album && album.id !== undefined && album.id !== null) {
                    albumsById[String(album.id)] = album;
                }
            });

            var p = new playlist(self.client, self.uid);
            var data = { tracks: [], albums: [], artists: [], playlists: [], books: [], podcasts: [] };
            trackRefs.forEach(function (ref) {
                var track = tracksById[ref.id];
                if (track) {
                    data[favorites.trackSection(track)].push(p.trackToSong(track, false, false, false));
                }
            });
            albumIds.forEach(function (id) {
                var album = albumsById[id];
                if (album) {
                    var item = p.albumToAlbum(album);
                    self.titles[item.id] = item.title;
                    data[favorites.albumSection(album)].push(item);
                }
            });
            (rows.artists || []).forEach(function (row) {
                var artist = row && (row.artist || row);
                if (artist && artist.id !== undefined && artist.id !== null) {
                    data.artists.push(p.artistToArtist(artist));
                }
            });
            (rows.playlists || []).forEach(function (row) {
                var likedPlaylist = row && (row.playlist || row);
                if (likedPlaylist && likedPlaylist.uid !== undefined && likedPlaylist.kind !== undefined) {
                    if (String(likedPlaylist.uid) + ':' + String(likedPlaylist.kind) === String(self.uid) + ':3') {
                        return;
                    }
                    var item = p.landingToPlaylist(likedPlaylist);
                    self.titles[item.id] = item.title;
                    data.playlists.push(item);
                }
            });
            Object.keys(data).forEach(function (key) { self._decorateItems(data[key]); });
            self._favoritesData = data;
            self._favoritesDataAt = Date.now();
            return data;
        });
    });
};

// Volumio после снятия сердечка всегда удаляет запись из локального избранного
// и присылает эту страницу в UI. Для Яндекса лайк живёт только на сервере,
// поэтому для его URI перехватываем именно финальную часть ядра. Плагин снимает
// лайк сам, а ядру возвращаем никогда не завершающийся kew-промис: так его
// `.then` не удалит чужую запись и не откроет локальное «Избранное» Volumio.
yandexMusic.prototype._installFavouriteHook = function () {
    var self = this;
    var manager = self.commandRouter && self.commandRouter.playListManager;
    if (!manager || typeof manager.removeFromFavourites !== 'function') {
        return;
    }
    if (self._favouriteHook && self._favouriteHook.manager === manager &&
        manager.removeFromFavourites === self._favouriteHook.wrapper) {
        return;
    }
    self._uninstallFavouriteHook();
    var original = manager.removeFromFavourites;
    var wrapper = function (name, service, uri) {
        if (service === 'yandex_music' && favorites.targetFromUri(uri)) {
            var pending = libQ.defer();
            Promise.resolve().then(function () {
                return self.removeFromFavourites({ uri: uri, service: service });
            }).catch(function (err) {
                if (self.logger) {
                    self.logger.warn('YANDEX_MUSIC: снятие лайка: ' +
                        (err && err.message ? err.message : err));
                }
            });
            return pending.promise;
        }
        return original.apply(this, arguments);
    };
    self._favouriteHook = { manager: manager, original: original, wrapper: wrapper };
    manager.removeFromFavourites = wrapper;
};

yandexMusic.prototype._uninstallFavouriteHook = function () {
    var hook = this._favouriteHook;
    if (!hook) {
        return;
    }
    if (hook.manager.removeFromFavourites === hook.wrapper) {
        hook.manager.removeFromFavourites = hook.original;
    }
    this._favouriteHook = null;
};

yandexMusic.prototype._refreshCurrentPage = function () {
    var self = this;
    var uri = self._currentBrowseUri;
    if (!uri || typeof self.handleBrowseUri !== 'function') {
        return;
    }
    Promise.resolve().then(function () {
        return self.handleBrowseUri(uri);
    }).then(function (response) {
        if (!response || self._currentBrowseUri !== uri ||
            !self.commandRouter || typeof self.commandRouter.broadcastMessage !== 'function') {
            return;
        }
        self.commandRouter.broadcastMessage('pushBrowseLibrary', response);
    }).catch(function (err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: обновление страницы после лайка: ' +
                (err && err.message ? err.message : err));
        }
    });
};

yandexMusic.prototype._decorateItems = function (items) {
    var self = this;
    if (!Array.isArray(items)) {
        return items;
    }
    self._rememberBookTracks(items);
    items.forEach(function (item) {
        if (!item || item.type === 'title') {
            return;
        }
        var target = favorites.targetFromUri(item.uri);
        if (!target) {
            return;
        }
        // В Volumio сердечко на карточке рисуется только у song и
        // folder-with-favourites. Песни остаются song, а обложки
        // альбомов/исполнителей/плейлистов/книг/подкастов получают
        // folder-with-favourites: переход по ним по-прежнему открывает карточку.
        if (target.type !== 'track') {
            item.type = 'folder-with-favourites';
        }
        if (!self._likedSets) {
            return;
        }
        var set = self._likedSets[favorites.PLURALS[target.type]] || {};
        var liked = !!set[target.id];
        // Ядро Volumio проверяет британское favourite в меню и условия
        // показа кнопки, а его CSS красит зелёным американское favorite.
        // Передаём оба: так состояние сердечка одинаково для обоих механизмов.
        item.favourite = liked;
        item.favorite = liked;
    });
    return items;
};

// --- Закладки аудиокниг -----------------------------------------------------

yandexMusic.prototype._saveBookState = function () {
    var self = this;
    try {
        Bookmarks.writeState(self._bookStatePath, self._bookState);
    } catch (e) {
        self.logger.warn('YANDEX_MUSIC: закладки аудиокниг не сохранены: ' + (e.message || e));
    }
};

yandexMusic.prototype._rememberBookTracks = function (items) {
    var self = this;
    if (!self._bookState) return;
    try {
        if (Bookmarks.rememberSongs(self._bookState, items)) self._saveBookState();
    } catch (e) {
        if (self.logger && typeof self.logger.warn === 'function') {
            self.logger.warn('YANDEX_MUSIC: метаданные глав не записаны: ' + (e.message || e));
        }
    }
};

yandexMusic.prototype._makeBookStartRow = function (p, tracks) {
    var self = this;
    var plan = Bookmarks.resumePlan(self._bookState, String(p.playlist_id), tracks, function () { return 0; });
    var resume = plan.mode === 'resume';
    var chapter = resume ? self._bookState.chapters[plan.chapterId] : null;
    var title = self.getI18n(resume ? 'BOOK_RESUME' : 'BOOK_START');
    return {
        id: 'yandex_music-book-' + p.playlist_id + '-' + (resume ? 'resume' : 'start'),
        service: 'yandex_music',
        type: 'song',
        name: title,
        title: title,
        album: p.title || (tracks[0] && tracks[0].album) || '',
        artist: chapter ? chapter.chapterTitle : ((tracks[0] && tracks[0].artist) || ''),
        duration: resume ? Math.max(0, (chapter.duration || 0) - plan.saved) : 0,
        albumart: (tracks[0] && tracks[0].albumart) || '',
        uri: 'yandex_music/book/' + encodeURIComponent(String(p.playlist_id)) + '/' +
            (resume ? 'resume' : 'start') + '?t=' + Date.now(),
        favourite: false,
        favorite: false
    };
};

yandexMusic.prototype._recordBookPosition = function (chapterId, rawSeek, duration) {
    var self = this;
    var mark = Bookmarks.recordPosition(self._bookState, chapterId, rawSeek, duration, Date.now());
    if (mark) self._saveBookState();
    return mark;
};

yandexMusic.prototype._bookPositionFromMpdStatus = function (status, fallbackDuration) {
    if (!status || typeof status !== 'object') return null;
    if (status.state !== 'play' && status.state !== 'pause') return null;
    var elapsed = Number(status.elapsed);
    if (!isFinite(elapsed) || elapsed < 0) return null;
    var duration = Number(status.duration);
    if (!(duration > 0) && typeof status.time === 'string') {
        duration = Number(status.time.split(':')[1]);
    }
    if (!(duration > 0)) duration = Number(fallbackDuration);
    return { seek: elapsed * 1000, duration: duration > 0 ? duration : 0 };
};

yandexMusic.prototype._saveBookMarkNow = function () {
    var self = this;
    function warn(e) {
        self.logger.warn('YANDEX_MUSIC: позиция книги не сохранена: ' + (e.message || e));
    }
    try {
        var state = self.commandRouter.stateMachine.getState();
        if (!state || state.status !== 'play') return Promise.resolve(null);
        var chapterId = self._trackIdFromState(state);
        if (!chapterId) return Promise.resolve(null);
        var fallbackDuration = state.duration;
        var mpd = self.mpdPlugin;
        if (!mpd || typeof mpd.sendMpdCommand !== 'function') {
            return Promise.resolve(self._recordBookPosition(chapterId, state.seek, fallbackDuration));
        }
        // В consume-режиме Volumio getState().seek — это локальный таймер,
        // который не учитывает перемотку MPD. Для закладки читаем реальную
        // позицию у MPD, иначе после «Продолжить с закладки» она откатится
        // к нескольким секундам и перезапишет правильное место в книге.
        return Promise.resolve()
            .then(function () { return mpd.sendMpdCommand('status', []); })
            .then(function (status) {
                var position = self._bookPositionFromMpdStatus(status, fallbackDuration);
                if (!position) return null;
                // Пока ждали MPD, глава могла смениться. Старую позицию
                // новой главе не приписываем.
                var latest = self.commandRouter.stateMachine.getState();
                if (!latest || self._trackIdFromState(latest) !== chapterId) return null;
                return self._recordBookPosition(chapterId, position.seek, position.duration);
            })
            .catch(function (e) { warn(e); return null; });
    } catch (e) {
        warn(e);
        return Promise.resolve(null);
    }
};

yandexMusic.prototype._bookMarksTick = function () {
    this._saveBookMarkNow();
};

yandexMusic.prototype._startBookMarkTimer = function () {
    var self = this;
    if (self._bookMarkTimer) clearInterval(self._bookMarkTimer);
    self._bookMarkTimer = setInterval(function () { self._bookMarksTick(); }, 10000);
    if (self._bookMarkTimer && typeof self._bookMarkTimer.unref === 'function') self._bookMarkTimer.unref();
    self._bookMarksTick();
};

yandexMusic.prototype._stopBookMarkTimer = function () {
    var self = this;
    self._saveBookMarkNow();
    if (self._bookMarkTimer) clearInterval(self._bookMarkTimer);
    self._bookMarkTimer = null;
};

yandexMusic.prototype._explodeBook = function (bookId, mode) {
    var self = this;
    var defer = libQ.defer();
    if (!self.playlists[bookId]) {
        self.playlists[bookId] = new playlist(self.client, self.uid, bookId, 'album', self.logger);
    }
    var p = self.playlists[bookId];
    p.fetch().then(function (tracks) {
        self._rememberBookTracks(tracks);
        if (mode !== 'resume') {
            defer.resolve(tracks.slice());
            return;
        }
        var plan = Bookmarks.resumePlan(self._bookState, bookId, tracks, Math.random);
        if (plan.stale) {
            delete self._bookState.books[bookId];
            self._saveBookState();
        }
        if (plan.mode !== 'resume') {
            defer.resolve(tracks.slice());
            return;
        }
        var chosen = Object.assign({}, tracks[plan.index], {
            resumeBookId: bookId,
            resumeSeek: plan.seek
        });
        var result = [chosen];
        tracks.forEach(function (track, index) {
            if (index !== plan.index) result.push(track);
        });
        defer.resolve(result);
    }).fail(function (err) {
        defer.reject(new Error(err));
    });
    return defer.promise;
};

yandexMusic.prototype._applyBookSeek = function (track, seq) {
    var self = this;
    if (!track || !track.resumeBookId || !(Number(track.resumeSeek) > 0)) return libQ.resolve();
    var seek = Math.max(0, Math.floor(Number(track.resumeSeek)));
    var defer = libQ.defer();
    // Даём MPD начать выбранную главу, затем переводим позицию с откатом.
    setTimeout(function () {
        if (seq !== self._bookSeekSeq) {
            defer.resolve();
            return;
        }
        Promise.resolve().then(function () {
            // Активная реализация ControllerMpd.seek в Volumio ждёт миллисекунды
            // и сама делит их на 1000 перед командой MPD. В закладке — секунды.
            self.logger.info('YANDEX_MUSIC: продолжаю книгу с позиции ' + seek + ' с');
            return self.mpdPlugin.seek(seek * 1000);
        }).then(function (result) {
            // getState() в consume-режиме отдаёт currentSeek локального таймера,
            // а не позицию, которую мы только что передали MPD. Переставляем
            // его вместе с UI, иначе полоса и закладки снова начнутся с нуля.
            self._syncStateMachineSeek(seek * 1000);
            defer.resolve(result);
        }, function (e) {
            self.logger.warn('YANDEX_MUSIC: не удалось продолжить книгу с позиции ' + seek + ': ' + (e.message || e));
            defer.resolve();
        });
    }, 250);
    return defer.promise;
};

yandexMusic.prototype._syncStateMachineSeek = function (positionMs) {
    var self = this;
    try {
        var stateMachine = self.commandRouter && self.commandRouter.stateMachine;
        var position = Number(positionMs);
        if (!stateMachine || !isFinite(position) || position < 0) return;
        stateMachine.currentSeek = Math.round(position);
        if (typeof stateMachine.pushState === 'function') {
            var pushed = stateMachine.pushState();
            if (pushed && typeof pushed.catch === 'function') pushed.catch(function (e) {
                self.logger.warn('YANDEX_MUSIC: не удалось обновить позицию в UI: ' + (e && e.message ? e.message : e));
            });
        }
    } catch (e) {
        self.logger.warn('YANDEX_MUSIC: не удалось обновить позицию в UI: ' + (e.message || e));
    }
};

yandexMusic.prototype._refreshFavouriteItems = function () {
    var self = this;
    Object.keys(self.playlists || {}).forEach(function (key) {
        var p = self.playlists[key];
        if (p && Array.isArray(p.tracks)) {
            self._decorateItems(p.tracks);
        }
    });
    try {
        var root = self.browseCache.get('root');
        if (root && root.navigation && Array.isArray(root.navigation.lists)) {
            root.navigation.lists.forEach(function (list) { self._decorateItems(list.items); });
            // node-cache по умолчанию отдаёт копию: без обратной записи
            // сердечко обновлялось бы только в локальной копии и пропадало
            // при следующем открытии главной страницы.
            self.browseCache.set('root', root);
        }
    } catch (e) {
        // Кэш мог быть очищен во время входа/выхода — флаги обновятся при загрузке.
    }
};

yandexMusic.prototype._setLikeOnYandex = function (target, liked) {
    var self = this;
    return Promise.resolve(self.checkUid()).then(function (uid) {
        if (!uid) {
            throw new Error('not_authenticated');
        }
        return self.client.request.request(favorites.requestOptions(uid, target.type, target.id, liked));
    });
};

yandexMusic.prototype._updateLikedState = function (target, liked) {
    var self = this;
    if (!self._likedSets) {
        self._likedSets = favorites.emptySets();
    }
    var set = self._likedSets[favorites.PLURALS[target.type]];
    if (!set) {
        set = self._likedSets[favorites.PLURALS[target.type]] = {};
    }
    if (liked) {
        set[target.id] = true;
    } else {
        delete set[target.id];
    }
    self._likedSetsAt = Date.now();
    // Списки id и полные объекты для страницы «Избранное» могли устареть.
    // Следующее открытие раздела перечитает их с учётом нового лайка.
    self._likedRowsStale = true;
    self._favoritesData = null;
    self._favoritesDataAt = 0;
    if (target.type === 'track') {
        // Состав «Мне нравится» изменился на стороне Яндекса. Заставляем
        // кэш плейлиста перечитаться при следующем открытии.
        var own = self.uid + ':3';
        if (self.playlists[own]) {
            self.playlists[own].tracks = [];
        }
    }
    self._refreshFavouriteItems();
};

yandexMusic.prototype.addToFavourites = function (data) {
    var self = this;
    var uri = data && data.uri;
    var target = favorites.targetFromUri(uri);
    if (!target || favorites.isOwnLikesPlaylist(target, self.uid)) {
        return libQ.resolve();
    }
    // Volumio ждёт от плагина kew-совместимый Promise (с .fail).
    // Нативный Promise после then() валит backend с
    // "returnedData.then(...).fail is not a function".
    var defer = libQ.defer();
    // Избранное Яндекс Музыки — единственное место для сердечек плагина.
    // В локальное избранное Volumio больше не пишем: иначе один и тот же
    // трек появляется ещё и в «Мне нравится», а после снятия сердечка
    // остаётся там навсегда.
    self._setLikeOnYandex(target, true).then(function () {
        var state = { service: 'yandex_music', uri: uri, favourite: true };
        self._updateLikedState(target, true);
        self._refreshCurrentPage();
        // Websocket Volumio сам отправит это значение в UI событием
        // urifavourites; второй раз отсюда его отправлять не нужно.
        defer.resolve(state);
    }, function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: лайк ' + target.type + ' ' + target.id + ' не отправлен: ' + err);
        }
        self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
            self.getI18n('LIKE_ADD_FAILED') + ': ' + (err && err.message ? err.message : err));
        defer.resolve();
    });
    return defer.promise;
};

yandexMusic.prototype.removeFromFavourites = function (data) {
    var self = this;
    var target = favorites.targetFromUri(data && data.uri);
    if (!target || favorites.isOwnLikesPlaylist(target, self.uid)) {
        return libQ.resolve();
    }
    var defer = libQ.defer();
    self._setLikeOnYandex(target, false).then(function () {
        var state = { service: 'yandex_music', uri: data.uri, favourite: false };
        self._updateLikedState(target, false);
        self._refreshCurrentPage();
        // Для снятия ядро не вызывает свой emitFavourites: его локальный
        // обработчик отключён перехватом. Сообщаем плееру о сердечке сами.
        if (self.commandRouter && typeof self.commandRouter.emitFavourites === 'function') {
            self.commandRouter.emitFavourites(state);
        }
        defer.resolve(state);
    }, function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: снятие лайка ' + target.type + ' ' + target.id + ' не отправлено: ' + err);
        }
        self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
            self.getI18n('LIKE_REMOVE_FAILED') + ': ' + (err && err.message ? err.message : err));
        defer.resolve();
    });
    return defer.promise;
};

yandexMusic.prototype.listRoot = function () {
    var self = this;
    var defer = libQ.defer();

    // Корень теперь такой же, как в приложении Яндекс Музыки: избранное
    // и семь тематических папок. Никаких запросов к лентам при открытии
    // корня — раздел загружает свой набор блоков только по нажатию.
    Promise.resolve(self.checkUid()).then(function () {
        var items = pages.rootItems(function (key) { return self.getI18n(key); }, function (id) {
            return self._sectionVisible(id);
        });
        return {
            navigation: {
                lists: [{
                    availableListViews: ['grid', 'list'],
                    type: 'title',
                    title: self.getI18n('YM'),
                    items: items
                }]
            }
        };
    }).then(function (response) {
        defer.resolve(response);
    }).catch(function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: не удалось построить корневой каталог: ' +
                (err && err.message ? err.message : err));
        }
        defer.reject(err instanceof Error ? err : new Error('root_failed'));
    });

    return defer.promise;
};

yandexMusic.prototype._fetchPageBlock = function (url) {
    return this.client.request.request({
        method: 'GET',
        url: url
    }).then(function (response) {
        return pages.unwrap(response);
    });
};

yandexMusic.prototype._pageLogin = function (key) {
    return {
        navigation: { lists: [{
            availableListViews: ['list'],
            type: 'title',
            title: this.getI18n(key),
            items: []
        }] }
    };
};

yandexMusic.prototype.browsePage = function (id) {
    var self = this;
    var defer = libQ.defer();
    var spec = pages.PAGES[id];
    if (!spec) {
        return libQ.reject(new Error('unknown_page'));
    }
    if (!self._sectionVisible(id)) {
        return libQ.reject(new Error('section_disabled'));
    }

    Promise.resolve(self.checkUid()).then(function (uid) {
        if (!uid) {
            return self._pageLogin('PAGE_LOGIN');
        }
        if (id === 'collection') {
            return self._browseCollection();
        }
        var payload = {};
        var label = function (key) { return self.getI18n(key); };
        var safe = function (block) {
            if (block.kind === 'myWave') {
                return Promise.resolve();
            }
            var requests = block.urls ? block.urls.map(function (url, index) {
                return { url: url, key: block.keys[index] };
            }) : [{ url: block.url, key: block.key }];
            return Promise.all(requests.map(function (request) {
                return self._fetchPageBlock(request.url).then(function (data) {
                    payload[request.key] = data;
                }, function (err) {
                    if (self.logger) {
                        self.logger.warn('YANDEX_MUSIC: раздел ' + id + ', ' + request.url + ': ' +
                            (err && err.message ? err.message : err));
                    }
                });
            }));
        };
        return Promise.all(spec.map(safe)).then(function () {
            // В ленте чарта приходит только 10 позиций, хотя в плейлисте
            // 20 треков. Достаём полный чарт, а при сбое оставляем превью.
            if (id === 'trends') {
                var chart = pages.unwrap(payload.chart);
                var info = chart && chart.chart;
                if (info && info.uid !== undefined && info.kind !== undefined) {
                    return Promise.resolve(self.client.playlists.getPlaylistById(info.uid, info.kind)).then(function (full) {
                        payload.chartFull = pages.unwrap(full);
                    }, function (err) {
                        if (self.logger) {
                            self.logger.warn('YANDEX_MUSIC: полный чарт: ' +
                                (err && err.message ? err.message : err));
                        }
                    }).then(function () {
                        return self._finishPage(id, payload, label);
                    });
                }
            }
            return self._finishPage(id, payload, label);
        });
    }).then(function (response) {
        if (response) {
            defer.resolve(response);
        }
    }).catch(function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: не удалось открыть раздел ' + id + ': ' +
                (err && err.message ? err.message : err));
        }
        defer.reject(err instanceof Error ? err : new Error('page_failed'));
    });

    return defer.promise;
};

yandexMusic.prototype._finishPage = function (id, payload, label) {
    var p = new playlist(this.client, this.uid);
    var self = this;
    if (id === 'wave' && payload.waves !== undefined) {
        var catalog = pages.waveCatalog(payload.waves);
        if (catalog.length) {
            self._waveCatalog = catalog;
        }
    }
    var waveVisible = function(groupId, stationId) {
        if (!self._waveGroupVisible(groupId)) {
            return false;
        }
        return stationId === undefined || self._waveVisible(stationId);
    };
    var response = pages.buildPage(id, payload, p, label, waveVisible);
    response.navigation.lists.forEach(function (section) {
        section.items.forEach(function (item) {
            if (item && item.uri && (item.uri.indexOf('yandex_music/playlist/') === 0 ||
                item.uri.indexOf('yandex_music/radio/') === 0)) {
                self.titles[item.id] = item.title;
            }
        });
        self._decorateItems(section.items);
    });
    if (id === 'wave' && !response.navigation.lists.length) {
        response.navigation.lists.push({
            availableListViews: ['list'], type: 'title', title: label('MY_WAVE'), items: []
        });
    }
    return response;
};

yandexMusic.prototype._browseCollection = function () {
    var self = this;
    var warn = function (label, err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: коллекция, ' + label + ': ' +
                (err && err.message ? err.message : err));
        }
    };
    var ownRequest = Promise.resolve(self.client.user.getPlayLists(self.uid)).catch(function (err) {
        warn('мои плейлисты', err);
        return { result: [] };
    });
    return Promise.all([self._getFavorites(), ownRequest]).then(function (results) {
        var p = new playlist(self.client, self.uid);
        var own = pages.ownPlaylistItems(results[1], p).filter(function (item) {
            return item.id !== self.uid + ':3';
        });
        own.forEach(function (item) { self.titles[item.id] = item.title; });
        self._decorateItems(own);
        return pages.buildCollection(results[0], own, function (key) { return self.getI18n(key); });
    });
};

yandexMusic.prototype.browseMyPlaylists = function () {
    var self = this;
    var defer = libQ.defer();

    Promise.all([self.client.user.getPlayLists(self.uid), self._getLikedSets()]).then(function (results) {
        var resp = results[0];

        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": [
                            "grid","list"
                        ],
                        "type": "title",
                        "title": self.getI18n('MY_PLAYLISTS'),
                        // Собственный плейлист Яндекса «Мне нравится» (kind=3)
                        // намеренно не показываем: те же сердечки теперь
                        // собраны в корневой папке «Избранное».
                        "items": [],
                    }
                ]
            }
        };

        var p = new playlist(self.client, self.uid);
        var blocks = (resp.result || []).map(function (x) { return p.landingToPlaylist(x); }).filter(function (item) {
            return item.id !== self.uid + ':3';
        });
        for (var i = 0; i < blocks.length; ++i) {
            self.titles[blocks[i].id] = blocks[i].title;
            response.navigation.lists[0].items.push(blocks[i]);
        }
        self._decorateItems(response.navigation.lists[0].items);

        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.browseRadio = function (playlist_id) {
    var self = this;
    var defer = libQ.defer();

    // Always create new radio
    self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'radio', self.logger);
    self.playlists[playlist_id].title = self.titles[playlist_id];

    Promise.all([self.playlists[playlist_id].fetch(), self._getLikedSets()]).then(function (results) {
        var tracks = self._decorateItems(results[0]);
        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": ["list"],
                        "type": "playlist",
                        "title": self.playlists[playlist_id].title,
                        "items": tracks
                    }
                ]
            }
        };
        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.browsePlaylist = function (playlist_id) {
    var self = this;
    var defer = libQ.defer();

    if (!self.playlists[playlist_id]) {
        self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'playlist', self.logger);
        self.playlists[playlist_id].title = self.titles[playlist_id];
    }

    Promise.all([self.playlists[playlist_id].fetch(), self._getLikedSets()]).then(function (results) {
        var tracks = self._decorateItems(results[0]);
        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": ["list"],
                        "type": "playlist",
                        "title": self.playlists[playlist_id].title,
                        "items": tracks
                    }
                ]
            }
        };
        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.browseArtist = function (playlist_id) {
    var self = this;
    var defer = libQ.defer();

    var internal_id = 'a' + playlist_id;

    if (!self.playlists[internal_id]) {
        self.playlists[internal_id] = new playlist(self.client, self.uid, playlist_id, 'artist', self.logger);
    }

    var artist = self.playlists[internal_id];
    var albumsRequest = Promise.resolve(artist.fetch()).catch(function (err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: альбомы исполнителя ' + playlist_id + ': ' +
                (err && err.message ? err.message : err));
        }
        return [];
    });
    var popularRequest = Promise.resolve(artist.fetchArtistTopTracks()).catch(function (err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: популярные треки исполнителя ' + playlist_id + ': ' +
                (err && err.message ? err.message : err));
        }
        return [];
    });
    Promise.all([albumsRequest, popularRequest, self._getLikedSets()]).then(function (results) {
        var albums = self._decorateItems(results[0]);
        var popular = self._decorateItems(results[1]);
        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": ["list"],
                        "type": "playlist",
                        "title": self.getI18n('ARTIST_POPULAR'),
                        "items": popular
                    },
                    {
                        "availableListViews": ["grid", "list"],
                        "type": "folder",
                        "title": self.getI18n('ARTIST_ALBUMS'),
                        "items": albums
                    }
                ]
            }
        };
        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.browseAlbum = function (playlist_id) {
    var self = this;
    var defer = libQ.defer();

    if (!self.playlists[playlist_id]) {
        self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'album', self.logger);
    }

    Promise.all([self.playlists[playlist_id].fetch(), self._getLikedSets()]).then(function (results) {
        var tracks = self._decorateItems(results[0]);
        var p = self.playlists[playlist_id];
        if (p.isAudiobook && tracks.length) {
            tracks = [self._makeBookStartRow(p, tracks)].concat(tracks);
        }
        var response = {
            navigation: {
                lists: [
                    {
                        "availableListViews": ["list"],
                        "type": "folder",
                        "title": self.playlists[playlist_id].title,
                        "items": tracks
                    }
                ]
            }
        };
        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.onTrackChanging = function(track) {
    var self = this;

    var now = new Date().getTime();

    if (self.current_track) {
        var p = self.playlists[self.current_track.playlist_id];
        if (p && p.type == 'radio') {
            var played = (now - self.current_track.start) / 1000;
            var is_finished = Math.abs(played - self.current_track.duration) < 8;
            p.onEndTrack(self.current_track.track_id, played, is_finished).then(function () {
                p.fetch().then(function (tracks) {
                    // Станция сама добавляет треки в очередь — в строгом FLAC
                    // пополняем её только проверенными треками без потерь.
                    return self._filterFlacItems((p.new_tracks || []).slice(), 'радио');
                }).then(function (fresh) {
                    for (var i = 0; i < fresh.length; ++i) {
                        self.commandRouter.addQueueItems([{
                            uri: fresh[i].uri,
                            service: 'yandex_music',
                        }]);
                    }
                }).then(null, function (err) {
                });
            });
        }
    };

    var track_id = track.uri.split('/').pop();
    var ids = track_id.split('@');
    var playlist_id = (ids.length > 0) ? ids[1] : '';

    self.current_track = Object.assign({}, track);
    self.current_track.track_id = track_id;
    self.current_track.playlist_id = playlist_id;
    self.current_track.start = now;
};

yandexMusic.prototype.onTrackChanged = function() {
    var self = this;

    if (self.current_track && self.current_track.track_id && self.current_track.playlist_id) {
        var p = self.playlists[self.current_track.playlist_id];
        if (p && p.type == 'radio') {
            p.onStartTrack(self.current_track.track_id);
        }
    }
};

// Ключ трека без привязки к плейлисту/радио: один и тот же поток может
// встретиться в очереди несколько раз.
yandexMusic.prototype._streamKey = function(trackId) {
    return getTrackUrl.trackKey(trackId);
};

yandexMusic.prototype._rememberStream = function(trackId, data) {
    var self = this;
    var key = self._streamKey(trackId);
    self._streamToTrack[data.uri] = key;
    self._streamQuality[key] = {
        codec: data.codec,
        lossless: Quality.isLosslessCodec(data.codec)
    };
};

yandexMusic.prototype._trackIdFromState = function(state) {
    var self = this;
    if (!state || !state.uri) {
        return null;
    }
    var uri = String(state.uri);
    if (uri.indexOf('yandex_music/track/') === 0) {
        return self._streamKey(uri.split('/').pop());
    }
    // Volumio после addid/play сообщает service: 'mpd' и подставляет в state
    // подписанный URL потока. Узнаём его только по точному совпадению с URL,
    // который мы сами выдали MPD, и не трогаем чужие треки MPD.
    return self._streamToTrack[uri] || null;
};

yandexMusic.prototype._applyStreamQuality = function(state, key) {
    var self = this;
    if (!state || !key) {
        return;
    }
    var measured = self._streamInfo[key];
    if (measured) {
        var actual = StreamInfo.qualityFromInfo(measured);
        if (actual) {
            state.trackType = actual.trackType;
            state.samplerate = actual.samplerate;
            state.bitdepth = actual.bitdepth;
            state.bitrate = actual.bitrate;
            return;
        }
    }
    var known = self._streamQuality[key];
    if (!known) {
        return;
    }
    // До ответа ffprobe не выдаём формат вывода MPD за качество исходника.
    // Показываем только формат; частоту, разрядность и битрейт заполнит замер.
    state.trackType = Quality.displayCodec(known.codec);
    state.samplerate = '';
    state.bitdepth = '';
    state.bitrate = '';
};

yandexMusic.prototype._startStreamProbe = function(trackId, url) {
    var self = this;
    var key = self._streamKey(trackId);
    var seq = (self._streamProbeSeq[key] || 0) + 1;
    self._streamProbeSeq[key] = seq;
    StreamInfo.probeStream(url).then(function(info) {
        if (self._streamProbeSeq[key] !== seq) {
            return;
        }
        self._streamInfo[key] = info;
        self.logger.info('YANDEX_MUSIC: измерен поток ' + key + ': ' + info.codec +
            ', ' + info.sampleRate + ' Hz, ' + info.bitRate + ' bps, ' + info.bitDepth + ' bit');
        try {
            var state = self.commandRouter.stateMachine.getState();
            if (self._trackIdFromState(state) === key) {
                self._applyStreamQuality(state, key);
                if (typeof self.commandRouter.volumioPushState === 'function') {
                    self.commandRouter.volumioPushState(state);
                }
            }
        } catch (e) {
            self.logger.warn('YANDEX_MUSIC: не удалось обновить качество в state: ' + e);
        }
    }).catch(function(err) {
        if (self._streamProbeSeq[key] !== seq) {
            return;
        }
        self.logger.warn('YANDEX_MUSIC: не удалось измерить поток ' + key + ': ' +
            (err && err.message ? err.message : 'unknown error'));
    });
};

// Define a method to clear, add, and play an array of tracks
yandexMusic.prototype.clearAddPlayTrack = function(track) {
    var self = this;

    self._bookSeekSeq++;
    var bookSeq = self._bookSeekSeq;
    self._rememberBookTracks([track]);
    self.onTrackChanging(track);

    var track_id = track.uri.split('/').pop();
    var ids = track_id.split('@');
    var playlist_id = (ids.length > 0) ? ids[1] : '';
    var track_uri;

    self.positionAtPrefetch = -1;

    return self.mpdPlugin.sendMpdCommand('stop', [])
        .then(function () {
            return self.mpdPlugin.sendMpdCommand('clear', []);
        })
        .then(function () {
            return getTrackUrl(self.client, track_id, self.quality, self.logger);
        })
        .then(function (data) {
            track_uri = data.uri;
            self._rememberStream(track_id, data);
            self._startStreamProbe(track_id, track_uri);
            track.codec = Quality.displayCodec(data.codec);
            if (Number(data.bitrate) > 0) {
                track.bitrate = Number(data.bitrate);
            }
            return self.mpdPlugin.sendMpdCommand('addid "' + track_uri + '"', []);
        })
        .then(function (resp)  {
            if (resp && typeof resp.Id != undefined) {
                var cmds = [
                    {command: 'addtagid', parameters: [resp.Id, 'title', track.title]},
                    {command: 'addtagid', parameters: [resp.Id, 'album', track.album]},
                    {command: 'addtagid', parameters: [resp.Id, 'artist', track.artist]}
                ];
                return self.mpdPlugin.sendMpdCommandArray(cmds);
            } else {
                return libQ.resolve();
            }
        })
        .then(function () {
            self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
            return self.mpdPlugin.sendMpdCommand('play', []);
        })
        .then(function () {
            self.onTrackChanged();
            return self._applyBookSeek(track, bookSeq);
        });
};

// Prefetch for gapless Playback
yandexMusic.prototype.prefetch = function(track) {
    var self = this;

    self._rememberBookTracks([track]);
    self.onTrackChanging(track);

    var track_id = track.uri.split('/').pop();

    self.positionAtPrefetch = self.commandRouter.stateMachine.currentPosition;

    return getTrackUrl(self.client, track_id, self.quality, self.logger)
        .then(function (data) {
            self._rememberStream(track_id, data);
            self._startStreamProbe(track_id, data.uri);
            return self.mpdPlugin.sendMpdCommand('addid "' + data.uri + '"', [])
        })
        .then(function (resp)  {
            if (resp && typeof resp.Id != undefined) {
                var cmds = [
                    {command: 'addtagid', parameters: [resp.Id, 'title', track.title]},
                    {command: 'addtagid', parameters: [resp.Id, 'album', track.album]},
                    {command: 'addtagid', parameters: [resp.Id, 'artist', track.artist]}
                ];
                return self.mpdPlugin.sendMpdCommandArray(cmds);
            } else {
                return libQ.resolve();
            }
        })
        .then(function () {
            return self.mpdPlugin.sendMpdCommand('consume 1', []);
        })
        .then(function () {
            self.onTrackChanged();
            return libQ.resolve();
        });
}

// volumioPushState callback
yandexMusic.prototype.onPushState = function (state) {
    var self = this;

    if (self._qualityRepush) {
        return;
    }

    if (state) {
        var key = self._trackIdFromState(state);
        if (key) {
            var before = [state.trackType, state.samplerate, state.bitdepth, state.bitrate].join('|');
            self._applyStreamQuality(state, key);
            var after = [state.trackType, state.samplerate, state.bitdepth, state.bitrate].join('|');
            if (after !== before && typeof self.commandRouter.volumioPushState === 'function') {
                // Ядро сначала рассылает state интерфейсам и только потом вызывает
                // плагины. Отправляем исправленное качество ещё раз, иначе UI
                // увидит его только при следующем обновлении позиции.
                self._qualityRepush = true;
                try {
                    self.commandRouter.volumioPushState(state);
                } finally {
                    self._qualityRepush = false;
                }
            }
        }
    }

    // Volumio 3 increasePlaybackTimer set isConsume to false,
    // and prefetched track does not display metadata
    if (self.positionAtPrefetch >= 0) {
        if (state && state.service == 'yandex_music') {
            self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
            self.positionAtPrefetch = -1;
        }
    }
}

// Seek
yandexMusic.prototype.seek = function (timepos) {
    var self = this;

    return self.mpdPlugin.seek(timepos).then(function (result) {
        self._syncStateMachineSeek(Number(timepos));
        return result;
    });
};

// Stop
yandexMusic.prototype.stop = function() {
    var self = this;

    self._saveBookMarkNow();
    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.stop();
};

// Pause
yandexMusic.prototype.pause = function() {
    var self = this;

    self._saveBookMarkNow();
    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.pause();
};

// Resume
yandexMusic.prototype.resume = function () {
    var self = this;

    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.resume();
};

// Next
yandexMusic.prototype.next = function() {
    var self = this;

    self._saveBookMarkNow();
    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.next();
}

// Previous
yandexMusic.prototype.previous = function() {
    var self = this;
    self._bookSeekSeq++;
    self._saveBookMarkNow();
    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.previous();
}

// Get state
yandexMusic.prototype.getState = function() {
};

//Parse state
yandexMusic.prototype.parseState = function(sState) {
};

// Announce updated State
yandexMusic.prototype.pushState = function(state) {
    return this.commandRouter.servicePushState(state, 'yandex_music');
};

yandexMusic.prototype.explodeUri = function(curUri) {
    var self = this;

    // No wait for it
    self.checkUid();

    var response;
    var uriParts = curUri.split('/');

    if (curUri.startsWith('yandex_music')) {
        if (curUri.startsWith('yandex_music/book/')) {
            var bookParts = curUri.split(/[?#]/)[0].split('/');
            response = self._explodeBook(decodeURIComponent(bookParts[2]), bookParts[3] || 'start');
        } else if (curUri.startsWith('yandex_music/track/')) {
            var track_id = uriParts.pop();
            var ids = track_id.split('@');
            var playlist_id = (ids.length > 0) ? ids[1] : '';
            var p = self.playlists[playlist_id];
            if (!p) {
                p = new playlist(self.client, self.uid);
            }
            response = p.explodeTrack(curUri);
        } else if (curUri.startsWith('yandex_music/myplaylists')) {
            var defer = libQ.defer();
            self.client.user.getPlayLists(self.uid).then(function (resp) {
                var promises = [];
                for (var i = 0; i < resp.result.length; ++i) {
                    var id = resp.result[i].uid + ':' + resp.result[i].kind;
                    if (!self.playlists[id]) {
                        self.playlists[id] = new playlist(self.client, self.uid, id, 'playlist', self.logger);
                    }
                    promises.push(self.playlists[id].fetch());
                }
                libQ.all(promises).then(function (playlist_tracks) {
                    var tracks = [];
                    for (var i = 0; i < playlist_tracks.length; ++i) {
                        tracks = tracks.concat(playlist_tracks[i]);
                    }
                    defer.resolve(tracks);
                }).fail(function (err) {
                    defer.reject(new Error(err));
                });
            }).catch(function (err) {
                defer.reject(new Error(err));
            });
            response = defer.promise;
        } else if (curUri.startsWith('yandex_music/radio/')) {
            var playlist_id = uriParts.pop();
            if (!self.playlists[playlist_id]) {
                self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'radio', self.logger);
            }
            response = self.playlists[playlist_id].fetch();
        } else if (curUri.startsWith('yandex_music/playlist/')) {
            var playlist_id = uriParts.pop();
            if (!self.playlists[playlist_id]) {
                self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'playlist', self.logger);
            }
            response = self.playlists[playlist_id].fetch();
        } else if (curUri.startsWith('yandex_music/artist/')) {
            var defer = libQ.defer();
            var playlist_id = uriParts.pop();
            var internal_id = 'a' + playlist_id;
            if (!self.playlists[internal_id]) {
                self.playlists[internal_id] = new playlist(self.client, self.uid, playlist_id, 'artist', self.logger);
            }
            self.playlists[internal_id].fetch().then(function (albums) {
                var promises = [];
                for (var i = 0; i < albums.length; ++i) {
                    var id = albums[i].id;
                    if (!self.playlists[id]) {
                        self.playlists[id] = new playlist(self.client, self.uid, id, 'album', self.logger);
                    }
                    promises.push(self.playlists[id].fetch());
                }
                libQ.all(promises).then(function (album_tracks) {
                    var tracks = [];
                    for (var i = 0; i < album_tracks.length; ++i) {
                        tracks = tracks.concat(album_tracks[i]);
                    }
                    defer.resolve(tracks);
                }).fail(function (err) {
                    defer.reject(new Error(err));
                });
            }).fail(function (err) {
                defer.reject(new Error(err));
            });
            response = defer.promise;
        } else if (curUri.startsWith('yandex_music/album/')) {
            var playlist_id = uriParts.pop();
            if (!self.playlists[playlist_id]) {
                self.playlists[playlist_id] = new playlist(self.client, self.uid, playlist_id, 'album', self.logger);
            }
            response = self.playlists[playlist_id].fetch();
        } else {
            response = libQ.reject();
        }
    } else {
        response = libQ.reject();
    }

    if (!response || typeof response.then !== 'function') {
        return response;
    }
    // «Играть всё» по альбому/плейлисту Volumio раскрывает через explodeUri,
    // а не через уже отфильтрованный список. Строгий FLAC фильтрует и очередь.
    return response.then(function (tracks) {
        return self._filterFlacItems(tracks, curUri);
    });
};

yandexMusic.prototype.getAlbumArt = function (data, path) {

    var artist, album;

    if (data != undefined && data.path != undefined) {
        path = data.path;
    }

    var web;

    if (data != undefined && data.artist != undefined) {
        artist = data.artist;
        if (data.album != undefined)
            album = data.album;
        else album = data.artist;

        web = '?web=' + nodetools.urlEncode(artist) + '/' + nodetools.urlEncode(album) + '/large'
    }

    var url = '/albumart';

    if (web != undefined)
        url = url + web;

    if (web != undefined && path != undefined)
        url = url + '&';
    else if (path != undefined)
        url = url + '?';

    if (path != undefined)
        url = url + 'path=' + nodetools.urlEncode(path);

    return url;
};

yandexMusic.prototype.search = function (query) {
    return this._search(query.value, 'all');
};

yandexMusic.prototype._search = function (text, type) {
    var self = this;
    var defer = libQ.defer();

    Promise.all([self.client.search.search(text, 0, type, false), self._getLikedSets()]).then(function (results) {
        var resp = results[0];
        var response = {
            "title": self.getI18n('SEARCH_RESULTS'),
            "icon": "fa fa-music",
            "availableListViews": ["list", "grid"],
            "items": [
            ]
        };

        var p = new playlist(self.client, self.uid);
        var items;
        var block;
        var addSection = function (title, list) {
            if (!list || !list.length) {
                return;
            }
            response.items.push({ "type": "title", "title": title });
            for (var i = 0; i < list.length; ++i) {
                response.items.push(list[i]);
            }
        };

        block = resp.result.best;
        if (block && block.result) {
            var best = null;
            if (block.type == 'artist') {
                best = p.artistToArtist(block.result);
            } else if (block.type == 'album' || block.type == 'podcast' || block.type == 'book') {
                best = p.albumToAlbum(block.result);
            } else if (block.type == 'playlist') {
                best = p.landingToPlaylist(block.result);
                self.titles[best.id] = best.title;
            } else if (block.type == 'track') {
                best = p.trackToSong(block.result, false, false, false);
            }
            if (best) {
                response.items.push({"type": "title", "title": self.getI18n('SEARCH_BEST_SECTION')});
                response.items.push(best);
            }
        }

        block = resp.result.artists;
        if (block && block.results) {
            addSection(self.getI18n('SEARCH_ARTISTS_SECTION'),
                block.results.map(function (x) { return p.artistToArtist(x); }));
        }

        block = resp.result.albums;
        if (block && block.results) {
            addSection(self.getI18n('SEARCH_ALBUMS_SECTION'),
                block.results.map(function (x) { return p.albumToAlbum(x); }));
        }

        block = resp.result.playlists;
        if (block && block.results) {
            items = block.results.map(function (x) { return p.landingToPlaylist(x); });
            items.forEach(function (x) { self.titles[x.id] = x.title; });
            addSection(self.getI18n('SEARCH_PLAYLISTS_SECTION'), items);
        }

        block = resp.result.podcasts;
        if (block && block.results) {
            addSection(self.getI18n('SEARCH_PODCASTS_SECTION'),
                block.results.map(function (x) { return p.albumToAlbum(x); }));
        }

        block = resp.result.tracks;
        if (block && block.results) {
            addSection(self.getI18n('SEARCH_SONGS_SECTION'),
                block.results.map(function (x) { return p.trackToSong(x, false, false, false); }));
        }

        response.items = self._decorateItems(response.items);
        // Плоский ответ поиска: в списке песен тоже только проверенный FLAC.
        return self._filterFlacResponse(response, 'поиск').then(function () {
            defer.resolve(response);
        });
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};

yandexMusic.prototype.goto = function(data){
    var self = this;
    var defer = libQ.defer();

    self._search(data.value, data.type).then(function (data) {
        var response = {
            navigation: {
                lists: [
                    data 
                ]
            }
        };
        defer.resolve(response);
    }).catch(function (err) {
        defer.reject(new Error());
    });

    return defer.promise;
};
