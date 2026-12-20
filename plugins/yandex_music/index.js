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
var PluginUpdater = require('./plugin-update');
var util = require('util');

module.exports = yandexMusic;

// Сколько элементов показывать в каждой секции корневого каталога.
// Раньше лендинг Яндекса отдавал только четыре позиции — это выглядело как
// обрезанный каталог; теперь секции наполняются полными выборками API.
var ROOT_SECTION_LIMIT = 30;
var ROOT_ARTIST_LIMIT = 30;

function yandexMusic(context) {
    var self = this;

    self.context = context;
    self.commandRouter = self.context.coreCommand;
    self.logger = self.context.logger;
    self.configManager = self.context.configManager;
    self._updater = PluginUpdater.createUpdater({
        repo: 'RAV62/volumio',
        repoPath: 'plugins/yandex_music',
        branch: 'main',
        root: __dirname,
        logger: self.logger,
        userAgent: 'YandexMusicVolumio/0.3.0',
        skipFiles: ['config.json', '.gitignore', '.gitattributes'],
        // Пользовательские данные, иконки и крупные бинарники не тянем из git.
        skipPrefixes: ['icons/', 'screenshots/'],
        binaryPrefixes: ['yandex_music.png'],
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
    self._likedArtists = [];

    self.proxy = new proxy(self.logger);
}

yandexMusic.prototype.onVolumioStart = function()
{
    var self = this;
    var configFile = self.commandRouter.pluginManager.getConfigurationFile(this.context,'config.json');
    self.config = new (require('v-conf'))();
    self.config.loadFile(configFile);
    self.loadI18n();

    self.titles['user:onyourwave'] = self.getI18n('MY_WAVE');

    return libQ.resolve();
}

yandexMusic.prototype.onStart = function() {
    var self = this;

    self.addToBrowseSources();
    self.mpdPlugin = self.commandRouter.pluginManager.getPlugin('music_service', 'mpd');

    self.commandRouter.addCallback('volumioPushState', self.onPushState.bind(self));

    self.initClient();

    // Прокси теперь нужен не только для FLAC, но и для режима auto:
    // он слушает только 127.0.0.1 и не зависит от выбранного качества.
    self.quality = Quality.normalizeQuality(self.config.get('quality'), self.config.get('hq'));
    self.proxy.start();

    return libQ.resolve();
};

yandexMusic.prototype.onStop = function() {
    var self = this;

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
            defer.resolve(uiconf);
        })
        .fail(function()
        {
            defer.reject(new Error());
        });

    return defer.promise;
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
    self.config.set('hq', quality === Quality.QUALITY_AUTO);
    self.commandRouter.pushToastMessage('success', self.getI18n('PLAYBACK'), self.getI18n('PLAYBACK_UPDATED'));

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

yandexMusic.prototype.handleBrowseUri = function (curUri) {
    var self = this;

    var response;
    var uriParts = curUri.split('/');

    if (curUri.startsWith('yandex_music')) {
        if (curUri == 'yandex_music') {
            response = self.browseRoot();
        } else if (curUri == 'yandex_music/myplaylists') {
            response = self.browseMyPlaylists();
        } else if (curUri.startsWith('yandex_music/radio/')) {
            response = self.browseRadio(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/playlist/')) {
            response = self.browsePlaylist(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/artist/')) {
            response = self.browseArtist(uriParts.pop());
        } else if (curUri.startsWith('yandex_music/album/')) {
            response = self.browseAlbum(uriParts.pop());
        } else {
            response = libQ.reject();
        }
    } else {
        response = libQ.reject();
    }

    return response;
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
};

// Отметки «сердечко» из личной коллекции Яндекса. GET-списки лайков не
// содержат названий у альбомов, поэтому нам нужны именно множества id.
yandexMusic.prototype._getLikedSets = function (force) {
    var self = this;
    var now = Date.now();
    if (!force && self._likedSets && (now - (self._likedSetsAt || 0)) < 30000) {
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
            types.forEach(function (type, index) {
                sets[type] = favorites.parseLiked(type, responses[index].result);
            });
            var artistRows = Array.isArray(responses[2].result) ? responses[2].result : [];
            self._likedArtists = artistRows.map(function (row) { return row.artist || row; });
            self._likedSets = sets;
            self._likedSetsAt = Date.now();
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

yandexMusic.prototype._decorateItems = function (items) {
    var self = this;
    if (!self._likedSets || !Array.isArray(items)) {
        return items;
    }
    items.forEach(function (item) {
        if (!item || item.type === 'title') {
            return;
        }
        var target = favorites.targetFromUri(item.uri);
        if (!target) {
            return;
        }
        var set = self._likedSets[favorites.PLURALS[target.type]] || {};
        item.favourite = !!set[target.id];
    });
    return items;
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

yandexMusic.prototype._addLocalFavourite = function (uri) {
    var self = this;
    var pm = self.commandRouter && self.commandRouter.playListManager;
    if (!pm || !pm.favouritesPlaylistFolder || typeof pm.commonAddToPlaylist !== 'function') {
        return Promise.resolve();
    }
    try {
        return Promise.resolve(pm.commonAddToPlaylist(pm.favouritesPlaylistFolder, 'favourites', 'yandex_music', uri))
            .catch(function (err) {
                if (self.logger) {
                    self.logger.warn('YANDEX_MUSIC: локальное избранное не обновлено: ' +
                        (err && err.message ? err.message : err));
                }
            });
    } catch (err) {
        if (self.logger) {
            self.logger.warn('YANDEX_MUSIC: локальное избранное не обновлено: ' + err);
        }
        return Promise.resolve();
    }
};

yandexMusic.prototype.addToFavourites = function (data) {
    var self = this;
    var uri = data && data.uri;
    var target = favorites.targetFromUri(uri);
    if (!target || favorites.isOwnLikesPlaylist(target, self.uid)) {
        return Promise.resolve();
    }
    if (target.type !== 'track') {
        // У альбомов, исполнителей и плейлистов в локальном избранном Volumio
        // нет подходящего представления — синхронизируем только с Яндексом.
        return self._setLikeOnYandex(target, true).then(function () {
            self._updateLikedState(target, true);
        }).catch(function (err) {
            if (self.logger) {
                self.logger.error('YANDEX_MUSIC: лайк ' + target.type + ' ' + target.id + ' не отправлен: ' + err);
            }
            self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
                self.getI18n('LIKE_ADD_FAILED') + ': ' + (err && err.message ? err.message : err));
        });
    }
    return self._setLikeOnYandex(target, true).then(function () {
        self._updateLikedState(target, true);
        return self._addLocalFavourite(uri);
    }).catch(function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: лайк трека ' + target.id + ' не отправлен: ' + err);
        }
        self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
            self.getI18n('TRACK_LOCAL_ONLY') + ': ' + (err && err.message ? err.message : err));
        return self._addLocalFavourite(uri);
    });
};

yandexMusic.prototype.removeFromFavourites = function (data) {
    var self = this;
    var target = favorites.targetFromUri(data && data.uri);
    if (!target || favorites.isOwnLikesPlaylist(target, self.uid)) {
        return Promise.resolve();
    }
    return self._setLikeOnYandex(target, false).then(function () {
        self._updateLikedState(target, false);
    }).catch(function (err) {
        if (self.logger) {
            self.logger.error('YANDEX_MUSIC: снятие лайка ' + target.type + ' ' + target.id + ' не отправлено: ' + err);
        }
        self.commandRouter.pushToastMessage('error', self.getI18n('YM'),
            self.getI18n('LIKE_REMOVE_FAILED') + ': ' + (err && err.message ? err.message : err));
    });
};

yandexMusic.prototype.listRoot = function () {
    var self = this;
    var defer = libQ.defer();
    var safe = function (promise, fallback, label) {
        return Promise.resolve(promise).catch(function (err) {
            if (self.logger) {
                self.logger.warn('YANDEX_MUSIC: корневой каталог, ' + label + ': ' +
                    (err && err.message ? err.message : err));
            }
            return fallback;
        });
    };

    self._getLikedSets().then(function () {
        var p = new playlist(self.client, self.uid);
        var feeds = [
            safe(self.client.landing.getNewReleases(), { result: { newReleases: [] } }, 'новые релизы'),
            safe(self.client.landing.getNewPlaylists(), { result: { newPlaylists: [] } }, 'популярные плейлисты'),
            safe(self.client.landing.getNewPodcasts(), { result: { podcasts: [] } }, 'книги и подкасты'),
            safe(self.client.rotor.getRotorStationsDashboard(), { result: { stations: [] } }, 'моя волна')
        ];
        return Promise.all(feeds).then(function (responses) {
            var releaseIds = ((responses[0].result && responses[0].result.newReleases) || []).slice(0, ROOT_SECTION_LIMIT);
            var playlistRefs = ((responses[1].result && responses[1].result.newPlaylists) || []).slice(0, ROOT_SECTION_LIMIT);
            var podcastIds = ((responses[2].result && responses[2].result.podcasts) || []).slice(0, ROOT_SECTION_LIMIT);
            var stations = (responses[3].result && responses[3].result.stations) || [];

            var albumsRequest = releaseIds.length
                ? self.client.albums.getAlbumsByIds({ 'album-ids': releaseIds.join(',') })
                : Promise.resolve({ result: [] });
            var playlistsRequest = playlistRefs.length
                ? self.client.playlists.getPlaylistsByIds({
                    playlistIds: playlistRefs.map(function (x) { return x.uid + ':' + x.kind; })
                })
                : Promise.resolve({ result: [] });
            var podcastsRequest = podcastIds.length
                ? self.client.albums.getAlbumsByIds({ 'album-ids': podcastIds.join(',') })
                : Promise.resolve({ result: [] });

            return Promise.all([
                safe(albumsRequest, { result: [] }, 'альбомы'),
                safe(playlistsRequest, { result: [] }, 'плейлисты'),
                safe(podcastsRequest, { result: [] }, 'книги и подкасты')
            ]).then(function (details) {
                var albums = details[0].result || [];
                var playlistItems = (details[1].result || []).map(function (x) { return p.landingToPlaylist(x); });
                var podcastItems = (details[2].result || []).map(function (x) { return p.albumToAlbum(x); });
                playlistItems.forEach(function (x) { self.titles[x.id] = x.title; });

                var myWaveItems = [{
                    service: 'yandex_music',
                    type: 'playlist',
                    title: self.getI18n('MY_PLAYLISTS'),
                    artist: '',
                    album: '',
                    albumart: '/albumart?sourceicon=music_service/yandex_music/icons/playlist.png',
                    uri: 'yandex_music/myplaylists'
                }];
                stations.forEach(function (row) {
                    if (!row || !row.station) {
                        return;
                    }
                    var item = p.stationToRadio(row.station);
                    self.titles[item.id] = item.title;
                    myWaveItems.push(item);
                });

                var seenArtists = {};
                var artistItems = [];
                var addArtist = function (artist) {
                    if (!artist || artist.id === undefined || artist.id === null || artistItems.length >= ROOT_ARTIST_LIMIT) {
                        return;
                    }
                    var id = String(artist.id);
                    if (seenArtists[id]) {
                        return;
                    }
                    seenArtists[id] = true;
                    artistItems.push(p.artistToArtist(artist));
                };
                (self._likedArtists || []).slice(0, 12).forEach(addArtist);
                albums.forEach(function (album) {
                    (album.artists || []).forEach(addArtist);
                });

                var lists = [
                    {
                        availableListViews: ['grid', 'list'],
                        type: 'title',
                        title: self.getI18n('MY_WAVE'),
                        items: myWaveItems
                    },
                    {
                        availableListViews: ['grid', 'list'],
                        type: 'title',
                        title: self.getI18n('MY_NEW_RELEASES'),
                        items: albums.map(function (x) { return p.albumToAlbum(x); })
                    },
                    {
                        availableListViews: ['grid', 'list'],
                        type: 'title',
                        title: self.getI18n('MY_POP_PLAYLISTS'),
                        items: playlistItems
                    },
                    {
                        availableListViews: ['grid', 'list'],
                        type: 'title',
                        title: self.getI18n('MY_BOOKS_PODCASTS'),
                        items: podcastItems
                    },
                    {
                        availableListViews: ['grid', 'list'],
                        type: 'title',
                        title: self.getI18n('MY_ARTISTS'),
                        items: artistItems
                    }
                ];
                lists.forEach(function (list) { self._decorateItems(list.items); });
                return { navigation: { lists: lists } };
            });
        });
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
                        "items": [
                            {
                                id: self.uid + ':3',
                                service: 'yandex_music',
                                type: 'playlist',
                                name: self.getI18n('MY_LIKES'),
                                title: self.getI18n('MY_LIKES'),
                                albumart: 'https://avatars.yandex.net/get-music-user-playlist/11418140/favorit-playlist-cover.bb48fdb9b9f4/200x200',
                                uri: 'yandex_music/playlist/' + self.uid + ':3',
                            },
                        ],
                    }
                ]
            }
        };

        // Likes playlist: kind=3
        self.titles[self.uid + ':3'] = self.getI18n('MY_LIKES');

        var p = new playlist(self.client, self.uid);
        var blocks = resp.result.map(function (x) { return p.landingToPlaylist(x); });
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
                    for (var i = 0; i < p.new_tracks.length; ++i) {
                        self.commandRouter.addQueueItems([{
                            uri: p.new_tracks[i].uri,
                            service: 'yandex_music',
                        }]);
                    }
                }).fail(function (err) {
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
            return libQ.resolve();
        });
};

// Prefetch for gapless Playback
yandexMusic.prototype.prefetch = function(track) {
    var self = this;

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

    return self.mpdPlugin.seek(timepos);
};

// Stop
yandexMusic.prototype.stop = function() {
    var self = this;

    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.stop();
};

// Pause
yandexMusic.prototype.pause = function() {
    var self = this;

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

    self.commandRouter.stateMachine.setConsumeUpdateService('mpd');
    return self.mpdPlugin.next();
}

// Previous
yandexMusic.prototype.previous = function() {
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
        if (curUri.startsWith('yandex_music/track/')) {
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

    return response;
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
        defer.resolve(response);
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
