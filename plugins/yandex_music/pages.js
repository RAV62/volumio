'use strict';

// Разделы главной страницы Яндекс Музыки. Это обычные папки Volumio:
// содержимое загружается только при открытии раздела, а не при построении
// корня. Такой же принцип использует само приложение Яндекса.
var SECTION_LIMIT = 30;

var ROOT_PAGES = [
    { id: 'wave', titleKey: 'MY_WAVE', icon: 'my_wave.png', uri: 'yandex_music/page/wave' },
    { id: 'foryou', titleKey: 'PAGE_FOR_YOU', icon: 'for_you.png', uri: 'yandex_music/page/foryou' },
    { id: 'trends', titleKey: 'PAGE_TRENDS', icon: 'trends.png', uri: 'yandex_music/page/trends' },
    { id: 'books', titleKey: 'PAGE_BOOKS', icon: 'books.png', uri: 'yandex_music/page/books' },
    { id: 'podcasts', titleKey: 'PAGE_PODCASTS', icon: 'podcasts.png', uri: 'yandex_music/page/podcasts' },
    { id: 'collection', titleKey: 'PAGE_COLLECTION', icon: 'collection.png', uri: 'yandex_music/page/collection' },
    { id: 'kids', titleKey: 'PAGE_KIDS', icon: 'for_kids.png', uri: 'yandex_music/page/kids' }
];

var PAGES = {
    wave: [
        { kind: 'myWave', key: 'personal', titleKey: 'MY_WAVE' },
        { kind: 'waves', key: 'waves', url: '/landing-blocks/waves', titleKey: 'MY_WAVE' }
    ],
    foryou: [
        { kind: 'newReleases', key: 'newReleases', url: '/landing-blocks/new-releases', titleKey: 'MY_NEW_RELEASES' },
        { kind: 'playlists', key: 'recommended', url: '/landing/block/recommended-playlists', titleKey: 'FOR_YOU_RECOMMENDED' },
        { kind: 'playlists', key: 'personal', url: '/landing-blocks/personal-playlists', titleKey: 'FOR_YOU_PERSONAL' },
        { kind: 'artists', key: 'artists', url: '/landing-blocks/artists', titleKey: 'FOR_YOU_ARTISTS' }
    ],
    trends: [
        { kind: 'chart', key: 'chart', url: '/landing/block/chart', titleKey: 'CHART_TITLE' },
        { kind: 'releasePlaylist', key: 'hotNew', url: '/landing/block/open-playlist/RUSSIA_hot_this_month', titleKey: 'TREND_HOT_NEW' },
        { kind: 'newReleases', key: 'albumsMonth', url: '/landing/block/editorial/new-releases/ALL_albums_of_the_month', titleKey: 'ALBUMS_OF_MONTH' },
        { kind: 'playlists', key: 'newPlaylists', url: '/landing-blocks/new-playlists', titleKey: 'MORE_NEW_PLAYLISTS' }
    ],
    books: [
        { kind: 'albums', key: 'editorial', url: '/landing/block/non-music/editorial/compilation/2026_editors_audiobooks_choice', titleKey: 'BOOKS_EDITORIAL' },
        { kind: 'albums', key: 'chart', url: '/landing/block/chart/album/editorial_audiobooks_CHART', titleKey: 'BOOKS_CHART' },
        { kind: 'albums', key: 'new', url: '/landing/block/non-music/editorial/compilation/new_arrivals', titleKey: 'BOOKS_NEW' }
    ],
    podcasts: [
        { kind: 'albums', key: 'top', url: '/landing/block/non-music/editorial/compilation/top100_podcasts2026', titleKey: 'PODCASTS_TOP' },
        { kind: 'albums', key: 'chart', url: '/landing/block/chart/album/podkst_chart_web', titleKey: 'PODCASTS_CHART' },
        { kind: 'releasePlaylist', key: 'new', url: '/landing/block/non-music/open-playlist/new_episodes_web', titleKey: 'PODCASTS_NEW' }
    ],
    collection: [],
    kids: [
        { kind: 'promotions', keys: ['promo', 'pack'], urls: [
            '/landing/block/editorial-promotion/Promotions_main_child',
            '/landing/block/editorial-promotion/ITOGI_KIDS_PROMOTION'
        ], titleKey: 'KIDS_BEST' },
        { kind: 'albums', key: 'songs', url: '/landing/block/non-music/editorial/compilation/kids_songs_new', titleKey: 'KIDS_SONGS' },
        { kind: 'albums', key: 'editorial', url: '/landing/block/non-music/editorial/compilation/2026_editors_choice_kids', titleKey: 'KIDS_EDITORIAL' },
        { kind: 'playlists', key: 'winter', url: '/landing/block/non-music/editorial/compilation/kids_playlist_winter', titleKey: 'KIDS_PLAYLISTS' }
    ]
};

var WAVE_TITLES = {
    mix: 'WAVE_POPULAR',
    language: 'WAVE_LANGUAGE',
    genre: 'WAVE_GENRE',
    mood: 'WAVE_MOOD',
    activity: 'WAVE_ACTIVITY',
    diversity: 'WAVE_CHARACTER'
};

function unwrap(response) {
    if (response && response.result !== undefined) {
        return response.result;
    }
    return response || {};
}

function array(value) {
    return Array.isArray(value) ? value : [];
}

function limit(items) {
    return array(items).slice(0, SECTION_LIMIT);
}

function valid(item) {
    return !!(item && item.uri);
}

function coverUrl(uri, size) {
    return uri ? 'https://' + String(uri).replace('%%', size + 'x' + size) : '';
}

function list(title, items, views) {
    return {
        availableListViews: views || ['grid', 'list'],
        type: 'title',
        title: title,
        items: items
    };
}

function pageFolder(page, label) {
    return {
        id: 'page-' + page.id,
        service: 'yandex_music',
        type: 'folder',
        name: label,
        title: label,
        artist: '',
        album: '',
        albumart: '/albumart?sourceicon=music_service/yandex_music/icons/' + (page.icon || 'playlist.png'),
        uri: page.uri
    };
}

// Видимость разделов хранится в конфиге отдельными плоскими ключами:
// v-conf надёжно сохраняет их и не перезаписывает весь объект настроек.
function sectionSetting(id) {
    return 'show_section_' + id;
}

function sectionVisible(value) {
    // Старые установки не содержат этих ключей — разделы включены по умолчанию.
    return !(value === false || value === 'false' || value === 0 || value === '0');
}

// Base64url не содержит точек и других символов, которые v-conf или WebUI
// могли бы принять за разделитель пути. Идентификатор станции остаётся
// однозначным: genre:rusrock и genre/rusrock не склеятся в один ключ.
function waveKey(value) {
    return Buffer.from(String(value), 'utf8').toString('base64')
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function waveGroupSetting(id) {
    return 'show_wave_group_' + waveKey(id);
}

function waveSetting(stationId) {
    return 'show_wave_' + waveKey(stationId);
}

function rootItems(label, visible) {
    return ROOT_PAGES.filter(function (page) {
        return typeof visible !== 'function' || visible(page.id);
    }).map(function (page) {
        return pageFolder(page, label(page.titleKey));
    });
}

function albumEntry(entry) {
    if (!entry || typeof entry !== 'object') {
        return null;
    }
    var data = entry.data || entry;
    var album = data.album || data;
    if (!album || album.id === undefined || album.id === null) {
        return null;
    }
    var normalized = Object.assign({}, album);
    var cover = album.cover || data.cover || entry.cover;
    normalized.coverUri = normalized.coverUri || (cover && cover.uri) ||
        (typeof cover === 'string' ? cover : '');
    normalized.artists = data.artists || album.artists || entry.artists || [];
    return normalized;
}

function albumItems(raw, p) {
    var result = unwrap(raw);
    var rows = array(result.newReleases);
    if (!rows.length) {
        rows = array(result.items);
    }
    return limit(rows.map(function (row) {
        var album = albumEntry(row);
        return album ? p.albumToAlbum(album) : null;
    }).filter(valid));
}

function playlistFrom(value, p) {
    var data = value && value.data ? value.data : value;
    var playlist = data && data.playlist ? data.playlist : data;
    if (!playlist || playlist.uid === undefined || playlist.kind === undefined) {
        return null;
    }
    return p.landingToPlaylist(playlist);
}

function playlistItems(raw, p) {
    var result = unwrap(raw);
    var rows = Array.isArray(result) ? result : array(result.items);
    if (!rows.length) {
        var own = array(result).length ? result : array(result.playlists);
        rows = own;
    }
    return limit(rows.map(function (row) {
        return playlistFrom(row, p);
    }).filter(valid));
}

function ownPlaylistItems(raw, p) {
    var result = unwrap(raw);
    var rows = Array.isArray(result) ? result : array(result.items || result.playlists);
    return limit(rows.map(function (row) {
        return playlistFrom(row, p);
    }).filter(valid));
}

function artistItems(raw, p) {
    var result = unwrap(raw);
    return limit(array(result.items).map(function (row) {
        var data = row && row.data ? row.data : row;
        var artist = data && (data.artist || data);
        return artist && artist.id !== undefined ? p.artistToArtist(artist) : null;
    }).filter(valid));
}

function chartSongs(raw, p) {
    var result = unwrap(raw);
    var chart = result.chart || result;
    var rows = array(chart.tracks);
    if (!rows.length) {
        rows = array(result.tracks);
    }
    var seen = {};
    return limit(rows.map(function (row) {
        var track = row && row.track ? row.track : row;
        if (!track || track.id === undefined || track.id === null) {
            return null;
        }
        var key = String(track.id);
        if (seen[key]) {
            return null;
        }
        seen[key] = true;
        return p.trackToSong(track, false, false, false);
    }).filter(valid));
}

function releasePlaylist(raw, p) {
    var result = unwrap(raw);
    var item = playlistFrom(result, p);
    return item ? [item] : [];
}

function waveRadio(wave, p) {
    if (!wave || !wave.stationId) {
        return null;
    }
    var id = String(wave.stationId);
    var split = id.indexOf(':');
    if (split < 1 || split === id.length - 1) {
        return null;
    }
    var item = p.stationToRadio({
        id: { type: id.slice(0, split), tag: id.slice(split + 1) },
        name: wave.title || id,
        // compactImageUrl у всех волн — одна белая заглушка. Настоящая
        // обложка каждой волны лежит в agent.cover.uri.
        fullImageUrl: (wave.agent && wave.agent.cover && wave.agent.cover.uri) ||
            wave.compactImageUrl || wave.imageUrl || ''
    });
    item.title = item.name = wave.title || id;
    return item;
}

function waveCatalog(raw) {
    var result = unwrap(raw);
    return array(result.waves).map(function (group) {
        group = group || {};
        var items = array(group.items).map(function (wave) {
            if (!wave || !wave.stationId) {
                return null;
            }
            var id = String(wave.stationId);
            return { id: id, title: wave.title || id };
        }).filter(Boolean);
        return {
            id: String(group.id || 'other'),
            title: group.title || '',
            items: items
        };
    }).filter(function (group) {
        return group.items.length > 0;
    });
}

function waveLists(raw, p, label, visible) {
    var result = unwrap(raw);
    var lists = [];
    array(result.waves).forEach(function (group) {
        if (typeof visible === 'function' && !visible(group.id)) {
            return;
        }
        var items = limit(array(group.items).map(function (wave) {
            return waveRadio(wave, p);
        }).filter(valid).filter(function (item) {
            return typeof visible !== 'function' || visible(group.id, item.id);
        }));
        if (!items.length) {
            return;
        }
        var title = WAVE_TITLES[group.id] ? label(WAVE_TITLES[group.id]) : (group.title || label('MY_WAVE'));
        lists.push(list(title, items));
    });
    return lists;
}

function promotionItems(raw) {
    var result = unwrap(raw);
    return array(result.promotions).map(function (promo) {
        if (!promo) {
            return null;
        }
        var weblink = String((promo.action && promo.action.weblink) || '');
        var match = /^\/(album|playlist|artist)\/(\d+)(?::(\d+))?/.exec(weblink);
        if (!match) {
            return null;
        }
        var id = match[1] === 'playlist' ? match[2] + ':' + (match[3] || '') : match[2];
        var title = promo.title || promo.subtitle || '';
        return {
            id: 'promo-' + (promo.featureId || id),
            service: 'yandex_music',
            type: 'folder',
            name: title,
            title: title,
            artist: promo.subtitle && promo.subtitle !== title ? promo.subtitle : '',
            album: title,
            // v0.4.6: промо-карточки — обычные плитки каталога, 400 px им не нужны.
            albumart: coverUrl(promo.imageUrl, 200) || '/albumart?sourceicon=music_service/yandex_music/icons/album.png',
            uri: 'yandex_music/' + match[1] + '/' + id
        };
    }).filter(valid);
}

function buildPage(id, payload, p, label, waveVisible) {
    var spec = PAGES[id];
    if (!spec) {
        return { navigation: { lists: [] } };
    }
    payload = payload || {};
    var lists = [];
    spec.forEach(function (block) {
        var title = label(block.titleKey);
        if (block.kind === 'myWave') {
            lists.push(list(title, [{
                id: 'user:onyourwave',
                service: 'yandex_music',
                type: 'playlist',
                name: title,
                title: title,
                artist: '',
                album: '',
                albumart: '/albumart?sourceicon=music_service/yandex_music/icons/playlist.png',
                uri: 'yandex_music/radio/user:onyourwave'
            }], ['list']));
        } else if (block.kind === 'waves') {
            lists = lists.concat(waveLists(payload[block.key], p, label, waveVisible));
        } else if (block.kind === 'promotions') {
            var promos = [];
            (block.keys || [block.key]).forEach(function (key) {
                promos = promos.concat(promotionItems(payload[key]));
            });
            if (promos.length) {
                lists.push(list(title, promos));
            }
        } else {
            var items = [];
            if (block.kind === 'newReleases' || block.kind === 'albums') {
                items = albumItems(payload[block.key], p);
            } else if (block.kind === 'playlists') {
                items = playlistItems(payload[block.key], p);
            } else if (block.kind === 'artists') {
                items = artistItems(payload[block.key], p);
            } else if (block.kind === 'chart') {
                items = chartSongs(payload.chartFull, p);
                if (!items.length) {
                    items = chartSongs(payload[block.key], p);
                }
            } else if (block.kind === 'releasePlaylist') {
                items = releasePlaylist(payload[block.key], p);
            }
            if (items.length) {
                lists.push(list(title, items, block.kind === 'chart' ? ['list'] : ['grid', 'list']));
            }
        }
    });
    return { navigation: { lists: lists } };
}

function buildCollection(data, own, label) {
    data = data || {};
    var lists = [];
    var tracks = array(data.tracks);
    var artists = array(data.artists);
    var ownPlaylists = array(own);
    var likedPlaylists = array(data.playlists);
    var albums = array(data.albums);
    var books = array(data.books);
    var podcasts = array(data.podcasts);
    if (tracks.length) {
        lists.push(list(label('COLLECTION_TRACKS'), tracks, ['list']));
    }
    if (artists.length) {
        lists.push(list(label('FAVORITE_ARTISTS'), artists));
    }
    if (ownPlaylists.length) {
        lists.push(list(label('MY_PLAYLISTS'), ownPlaylists));
    }
    if (likedPlaylists.length) {
        lists.push(list(label('FAVORITE_PLAYLISTS'), likedPlaylists));
    }
    if (albums.length) {
        lists.push(list(label('FAVORITE_ALBUMS'), albums));
    }
    if (books.length) {
        lists.push(list(label('FAVORITE_BOOKS'), books));
    }
    if (podcasts.length) {
        lists.push(list(label('FAVORITE_PODCASTS'), podcasts));
    }
    return { navigation: { lists: lists } };
}

module.exports = {
    SECTION_LIMIT: SECTION_LIMIT,
    ROOT_PAGES: ROOT_PAGES,
    PAGES: PAGES,
    unwrap: unwrap,
    albumEntry: albumEntry,
    albumItems: albumItems,
    playlistItems: playlistItems,
    ownPlaylistItems: ownPlaylistItems,
    artistItems: artistItems,
    chartSongs: chartSongs,
    releasePlaylist: releasePlaylist,
    waveRadio: waveRadio,
    waveCatalog: waveCatalog,
    waveLists: waveLists,
    promotionItems: promotionItems,
    sectionSetting: sectionSetting,
    sectionVisible: sectionVisible,
    waveKey: waveKey,
    waveGroupSetting: waveGroupSetting,
    waveSetting: waveSetting,
    WAVE_TITLES: WAVE_TITLES,
    rootItems: rootItems,
    buildPage: buildPage,
    buildCollection: buildCollection
};
