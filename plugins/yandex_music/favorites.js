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

function parseLiked(type, result) {
    var set = {};
    var rows;
    if (type === 'tracks') {
        rows = (result && result.library && result.library.tracks) || [];
    } else {
        rows = (result && Array.isArray(result) ? result : (result && result.result)) || [];
    }
    rows.forEach(function (row) {
        if (!row) {
            return;
        }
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

module.exports = {
    PLURALS: PLURALS,
    emptySets: emptySets,
    targetFromUri: targetFromUri,
    isOwnLikesPlaylist: isOwnLikesPlaylist,
    requestOptions: requestOptions,
    parseLiked: parseLiked
};
