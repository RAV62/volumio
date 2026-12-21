'use strict';

// Избранное Яндекса («сердечки»). В API лайки хранятся отдельно для треков,
// альбомов, исполнителей и плейлистов; у Volumio событие одно на все элементы.
var PLURALS = {
    track: 'tracks',
    album: 'albums',
    artist: 'artists',
    playlist: 'playlists'
};

function emptySets() {
    return { tracks: {}, albums: {}, artists: {}, playlists: {} };
}

function targetFromUri(uri) {
    if (typeof uri !== 'string') {
        return null;
    }
    // После id может идти @playlist_id (у трека) или /, ?, #.
    var match = uri.match(/^yandex_music\/(track|album|artist|playlist)\/([^/?#]+)/);
    if (!match) {
        return null;
    }
    var type = match[1];
    var id = match[2];
    if (type === 'track') {
        // id трека в Volumio: <track_id>:<album_id>[@<playlist_id>].
        id = id.split('@')[0].split(':')[0];
    }
    if (!id) {
        return null;
    }
    return { type: type, id: id === match[2] ? decodeURIComponent(id) : id };
}

function isOwnLikesPlaylist(target, uid) {
    return !!(target && target.type === 'playlist' && uid !== undefined &&
        uid !== null && String(target.id) === String(uid) + ':3');
}

function requestOptions(uid, type, id, liked) {
    var plural = PLURALS[type];
    if (!plural) {
        throw new Error('unknown_like_type');
    }
    var options = {
        method: 'POST',
        url: '/users/{userId}/likes/' + plural + (liked ? '/add-multiple' : '/remove'),
        path: { userId: uid },
        formData: {}
    };
    options.formData[plural.slice(0, -1) + '-ids'] = String(id);
    return options;
}

function likedRows(type, result) {
    var rows;
    if (type === 'tracks') {
        rows = (result && result.library && result.library.tracks) || [];
    } else {
        rows = (result && Array.isArray(result) ? result : (result && result.result)) || [];
    }
    return Array.isArray(rows) ? rows.filter(function (row) { return !!row; }) : [];
}

function parseLiked(type, result) {
    var set = {};
    likedRows(type, result).forEach(function (row) {
        if (type === 'playlists') {
            var playlist = row.playlist || row;
            if (playlist.uid !== undefined && playlist.kind !== undefined) {
                set[String(playlist.uid) + ':' + String(playlist.kind)] = true;
            }
            return;
        }
        if (type === 'artists') {
            row = row.artist || row;
        }
        if (row.id !== undefined && row.id !== null) {
            set[String(row.id)] = true;
        }
    });
    return set;
}

// В likes/tracks API отдаёт только id и albumId. Для пакетного запроса
// полных треков нужна пара id:albumId; без неё часть треков не находится.
function likedTrackRefs(rows) {
    var seen = {};
    var refs = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
        if (!row || row.id === undefined || row.id === null) {
            return;
        }
        var id = String(row.id);
        if (seen[id]) {
            return;
        }
        seen[id] = true;
        refs.push({
            id: id,
            albumId: row.albumId !== undefined && row.albumId !== null ? String(row.albumId) : ''
        });
    });
    return refs;
}

function likedAlbumRefs(rows) {
    var seen = {};
    var ids = [];
    (Array.isArray(rows) ? rows : []).forEach(function (row) {
        if (!row || row.id === undefined || row.id === null) {
            return;
        }
        var id = String(row.id);
        if (!seen[id]) {
            seen[id] = true;
            ids.push(id);
        }
    });
    return ids;
}

// Книги и подкасты в Яндекс Музыке приходят в likes/albums как обычные
// альбомы, а их выпуски — в likes/tracks как треки с особым type.
function albumSection(album) {
    var type = String((album && album.type) || '').toLowerCase();
    if (type === 'audiobook') {
        return 'books';
    }
    if (type === 'podcast') {
        return 'podcasts';
    }
    return 'albums';
}

function trackSection(track) {
    var type = String((track && track.type) || '').toLowerCase();
    if (type === 'audiobook') {
        return 'books';
    }
    if (type === 'podcast-episode' || type === 'podcast') {
        return 'podcasts';
    }
    return 'tracks';
}

module.exports = {
    PLURALS: PLURALS,
    emptySets: emptySets,
    targetFromUri: targetFromUri,
    isOwnLikesPlaylist: isOwnLikesPlaylist,
    requestOptions: requestOptions,
    likedRows: likedRows,
    parseLiked: parseLiked,
    likedTrackRefs: likedTrackRefs,
    likedAlbumRefs: likedAlbumRefs,
    albumSection: albumSection,
    trackSection: trackSection
};
