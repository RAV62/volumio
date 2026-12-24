'use strict';

// Закладки аудиокниг: последняя прослушанная глава и позиция для каждой книги.
// Здесь только чистые операции над состоянием и небольшое атомарное хранилище.
// Путь к книге в очереди Volumio не содержит названия книги, поэтому метаданные
// глав запоминаются отдельно при получении списка треков.
var fs = require('fs');
var path = require('path');

var MAX_BOOKS = 500;

function emptyState() {
	return { version: 1, chapters: {}, books: {} };
}

function finiteNumber(value) {
	var n = Number(value);
	return isFinite(n) && n >= 0 ? n : 0;
}

function sanitizeState(raw) {
	var state = emptyState();
	if (!raw || typeof raw !== 'object') return state;
	if (raw.chapters && typeof raw.chapters === 'object') {
		Object.keys(raw.chapters).forEach(function (key) {
			var chapter = raw.chapters[key];
			if (!chapter || typeof chapter !== 'object' || !chapter.bookId) return;
			state.chapters[key] = {
				chapterId: String(key),
				bookId: String(chapter.bookId),
				bookTitle: String(chapter.bookTitle || ''),
				chapterTitle: String(chapter.chapterTitle || ''),
				duration: finiteNumber(chapter.duration),
				albumart: String(chapter.albumart || '')
			};
		});
	}
	if (raw.books && typeof raw.books === 'object') {
		var entries = Object.keys(raw.books).map(function (key) {
			var mark = raw.books[key];
			if (!mark || typeof mark !== 'object' || !mark.chapterId) return null;
			if (!state.chapters[String(mark.chapterId)]) return null;
			return {
				bookId: String(key),
				chapterId: String(mark.chapterId),
				seek: finiteNumber(mark.seek),
				updatedAt: finiteNumber(mark.updatedAt)
			};
		}).filter(Boolean).sort(function (a, b) {
			return b.updatedAt - a.updatedAt;
		}).slice(0, MAX_BOOKS);
		entries.forEach(function (mark) { state.books[mark.bookId] = mark; });
	}
	return state;
}

function chapterFromSong(song) {
	if (!song || typeof song !== 'object' || song.isAudiobook !== true) return null;
	var uri = String(song.uri || '');
	var prefix = 'yandex_music/track/';
	if (uri.indexOf(prefix) !== 0) return null;
	var chapterId = uri.slice(prefix.length).split('@')[0].split(':')[0];
	if (!chapterId || !song.bookId) return null;
	return {
		chapterId: chapterId,
		bookId: String(song.bookId),
		bookTitle: String(song.bookTitle || song.album || ''),
		chapterTitle: String(song.title || song.name || ''),
		duration: finiteNumber(song.duration),
		albumart: String(song.albumart || '')
	};
}

function rememberSongs(state, songs) {
	var changed = false;
	(Array.isArray(songs) ? songs : []).forEach(function (song) {
		var info = chapterFromSong(song);
		if (!info) return;
		var previous = state.chapters[info.chapterId];
		if (previous && previous.bookId === info.bookId &&
			previous.bookTitle === info.bookTitle && previous.chapterTitle === info.chapterTitle &&
			previous.duration === info.duration && previous.albumart === info.albumart) return;
		state.chapters[info.chapterId] = info;
		changed = true;
	});
	return changed;
}

function clampSeconds(raw, duration) {
	var seconds = finiteNumber(raw);
	var dur = finiteNumber(duration);
	if (dur > 0 && seconds > dur) seconds = dur;
	return Math.floor(seconds);
}

function normalizeSeek(raw, duration) {
	var seek = Number(raw);
	if (!isFinite(seek) || seek < 0) return 0;
	// MPD/Volumio всегда сообщают seek в миллисекундах, а duration — в секундах.
	// Не угадываем единицы по величине: 91 мс в начале главы — это не 91 секунда.
	return clampSeconds(seek / 1000, duration);
}

function recordPosition(state, chapterId, rawSeek, rawDuration, now, randomFn) {
	var chapter = state.chapters[String(chapterId)];
	if (!chapter) return null;
	var duration = chapter.duration > 0 ? chapter.duration : finiteNumber(rawDuration);
	var seek = normalizeSeek(rawSeek, duration);
	// Дослушанную до конца книгу не предлагаем продолжить с последней секунды.
	if (duration > 0 && seek >= duration - 10) return null;
	if (seek < 0) return null;
	var previous = state.books[chapter.bookId];
	if (previous && previous.chapterId === chapter.chapterId && Math.abs(previous.seek - seek) < 2) return null;
	var mark = {
		bookId: chapter.bookId,
		chapterId: chapter.chapterId,
		seek: seek,
		updatedAt: finiteNumber(now || Date.now())
	};
	state.books[chapter.bookId] = mark;
	var keys = Object.keys(state.books);
	if (keys.length > MAX_BOOKS) {
		keys.sort(function (a, b) { return state.books[b].updatedAt - state.books[a].updatedAt; })
			.slice(MAX_BOOKS).forEach(function (key) { delete state.books[key]; });
	}
	return mark;
}

function chapterIdOf(song) {
	if (!song) return '';
	var uri = String(song.uri || '');
	var prefix = 'yandex_music/track/';
	if (uri.indexOf(prefix) === 0) return uri.slice(prefix.length).split('@')[0].split(':')[0];
	return String(song.id || '').split('@')[0].split(':')[0];
}

function resumePlan(state, bookId, items, randomFn) {
	var tracks = Array.isArray(items) ? items : [];
	var mark = state.books[String(bookId)];
	if (!mark) return { mode: 'none', stale: false };
	var index = -1;
	for (var i = 0; i < tracks.length; i++) {
		if (chapterIdOf(tracks[i]) === mark.chapterId) { index = i; break; }
	}
	if (index === -1) return { mode: 'none', stale: true };
	var duration = finiteNumber(tracks[index].duration);
	// В book_state.json позиция уже хранится в секундах.
	var saved = clampSeconds(mark.seek, duration);
	if (saved <= 0 || (duration > 0 && saved >= duration - 10)) return { mode: 'none', stale: true };
	// Небольшой откат, как в Звуке: после паузы не теряем первые слова главы.
	var rnd = typeof randomFn === 'function' ? randomFn() : Math.random();
	rnd = isFinite(rnd) ? Math.min(0.999999, Math.max(0, rnd)) : 0;
	var rollback = saved > 15 ? Math.floor(rnd * 15) : 0;
	return {
		mode: 'resume',
		chapterId: mark.chapterId,
		index: index,
		saved: saved,
		seek: Math.max(0, saved - rollback),
		mark: mark
	};
}

function readState(filePath, logger) {
	try {
		return sanitizeState(JSON.parse(fs.readFileSync(filePath, 'utf8')));
	} catch (e) {
		if (e && e.code !== 'ENOENT' && logger && typeof logger.warn === 'function') {
			logger.warn('YANDEX_MUSIC: закладки аудиокниг не прочитаны: ' + (e.message || e));
		}
		return emptyState();
	}
}

function writeState(filePath, state) {
	var dir = path.dirname(filePath);
	fs.mkdirSync(dir, { recursive: true });
	var tmp = filePath + '.tmp';
	fs.writeFileSync(tmp, JSON.stringify(state), 'utf8');
	fs.renameSync(tmp, filePath);
}

module.exports = {
	MAX_BOOKS: MAX_BOOKS,
	emptyState: emptyState,
	sanitizeState: sanitizeState,
	chapterFromSong: chapterFromSong,
	rememberSongs: rememberSongs,
	normalizeSeek: normalizeSeek,
	recordPosition: recordPosition,
	chapterIdOf: chapterIdOf,
	resumePlan: resumePlan,
	readState: readState,
	writeState: writeState
};
