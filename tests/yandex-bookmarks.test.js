'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Bookmarks = require('../plugins/yandex_music/bookmarks.js');

function song(chapterId, bookId, extra) {
  return Object.assign({
    uri: 'yandex_music/track/' + chapterId + ':abc@0',
    isAudiobook: true,
    bookId: bookId || 'book1',
    bookTitle: 'Книга',
    title: 'Глава ' + chapterId,
    duration: 100,
    albumart: 'https://avatars.yandex.net/get-music-content/book.jpg'
  }, extra || {});
}

test('Закладки: метаданные глав берутся только из аудиокниг и очищаются', function () {
  const state = Bookmarks.emptyState();
  assert.equal(Bookmarks.chapterFromSong(song('1', 'b', { isAudiobook: false })), null);
  assert.equal(Bookmarks.chapterFromSong(song('1', 'b', { uri: 'zvuk/track/1' })), null);
  assert.equal(Bookmarks.chapterFromSong(song('1', '', { bookId: '' })), null);
  assert.equal(Bookmarks.rememberSongs(state, [song('1'), song('2'), { isAudiobook: false, title: 'Обычный трек' }]), true);
  assert.deepEqual(Object.keys(state.chapters).sort(), ['1', '2']);
  assert.equal(Bookmarks.rememberSongs(state, [song('1')]), false);
  assert.equal(Bookmarks.rememberSongs(state, [song('1', 'book1', { title: 'Новое название' })]), true);
  assert.equal(state.chapters['1'].chapterTitle, 'Новое название');

  state.books.book1 = { bookId: 'book1', chapterId: '1', seek: 12, updatedAt: 100 };
  state.books.bad = { bookId: 'bad', chapterId: 'missing', seek: 1, updatedAt: 200 };
  const restored = Bookmarks.sanitizeState(JSON.parse(JSON.stringify(state)));
  assert.deepEqual(Object.keys(restored.books), ['book1']);
  assert.equal(restored.chapters['2'].bookTitle, 'Книга');
  assert.deepEqual(Bookmarks.sanitizeState(null), Bookmarks.emptyState());
  assert.deepEqual(Bookmarks.readState(path.join(__dirname, 'no-such-book-state.json')), Bookmarks.emptyState());
});

test('Закладки: позиция переводится из миллисекунд MPD и не сохраняется в конце главы', function () {
  assert.equal(Bookmarks.normalizeSeek(12345, 100), 12);
  assert.equal(Bookmarks.normalizeSeek(42, 100), 0);
  assert.equal(Bookmarks.normalizeSeek(91, 311), 0, 'короткий старт главы не превращается в 91 секунду');
  assert.equal(Bookmarks.normalizeSeek(500, 100), 0, 'полсекунды в миллисекундах округляются вниз');
  assert.equal(Bookmarks.normalizeSeek(150000, 100), 100, 'позиция не выходит за длительность главы');
  assert.equal(Bookmarks.normalizeSeek(-5, 100), 0);
  const state = Bookmarks.emptyState();
  Bookmarks.rememberSongs(state, [song('1'), song('2')]);
  assert.equal(Bookmarks.recordPosition(state, 'unknown', 10, 100, 1), null);
  const first = Bookmarks.recordPosition(state, '1', 10000, 100, 1000);
  assert.equal(first.seek, 10);
  assert.equal(Bookmarks.recordPosition(state, '1', 11000, 100, 2000), null, 'запись чаще раза в 2 секунды не нужна');
  assert.equal(Bookmarks.recordPosition(state, '1', 5000, 100, 3000).seek, 5, 'переход назад сохраняется');
  assert.equal(Bookmarks.recordPosition(state, '1', 90000, 100, 4000), null, 'последние 10 секунд не считаются закладкой');
  assert.equal(Bookmarks.recordPosition(state, '2', 25000, 100, 5000).chapterId, '2');
  assert.equal(state.books.book1.chapterId, '2');
  assert.equal(state.books.book1.seek, 25);
});

test('Закладки: старая книга ограничивается последними 500', function () {
  const state = Bookmarks.emptyState();
  for (let i = 0; i < 505; i++) state.chapters['c' + i] = { chapterId: 'c' + i, bookId: 'b' + i };
  for (let i = 0; i < 505; i++) Bookmarks.recordPosition(state, 'c' + i, 10, 100, 1000 + i);
  assert.equal(Object.keys(state.books).length, 500);
  assert.ok(state.books.b500);
  assert.equal(state.books.b0, undefined);
});

test('Закладки: продолжение открывает нужную главу первой и откатывает позицию на паузу', function () {
  const state = Bookmarks.emptyState();
  const tracks = [song('1'), song('2'), song('3')];
  Bookmarks.rememberSongs(state, tracks);
  assert.deepEqual(Bookmarks.resumePlan(state, 'book1', tracks, function () { return 0; }), { mode: 'none', stale: false });
  Bookmarks.recordPosition(state, '2', 60000, 100, 1000);
  const plan = Bookmarks.resumePlan(state, 'book1', tracks, function () { return 0.5; });
  assert.equal(plan.mode, 'resume');
  assert.equal(plan.chapterId, '2');
  assert.equal(plan.index, 1);
  assert.equal(plan.saved, 60);
  assert.equal(plan.seek, 60 - Math.floor(0.5 * 15));
  assert.equal(Bookmarks.resumePlan(state, 'book1', tracks, function () { return 0; }).seek, 60);

  state.books.book1.seek = 10;
  assert.equal(Bookmarks.resumePlan(state, 'book1', tracks, function () { return 0.9; }).seek, 10, 'короткий отрывок не откатывается');
  state.books.book1.chapterId = '3';
  state.books.book1.seek = 60;
  const stale = Bookmarks.resumePlan(state, 'book1', tracks.slice(0, 2), function () { return 0; });
  assert.deepEqual(stale, { mode: 'none', stale: true });
  state.books.book1.seek = 95;
  assert.equal(Bookmarks.resumePlan(state, 'book1', tracks, function () { return 0; }).stale, true);
});

test('Закладки: состояние переживает запись и чтение файла', function () {
  const dir = fs.mkdtempSync(path.join(__dirname, '.bookmarks-test-'));
  const file = path.join(dir, 'nested', 'book_state.json');
  try {
    const state = Bookmarks.emptyState();
    Bookmarks.rememberSongs(state, [song('1')]);
    Bookmarks.recordPosition(state, '1', 42000, 100, 1234);
    Bookmarks.writeState(file, state);
    const restored = Bookmarks.readState(file);
    assert.equal(restored.chapters['1'].chapterTitle, 'Глава 1');
    assert.equal(restored.books.book1.seek, 42);
    assert.equal(restored.books.book1.chapterId, '1');
    fs.writeFileSync(file, '{broken');
    const warnings = [];
    const fallback = Bookmarks.readState(file, { warn: function (text) { warnings.push(text); } });
    assert.deepEqual(fallback, Bookmarks.emptyState());
    assert.equal(warnings.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
