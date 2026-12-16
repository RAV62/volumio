'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { loadRadio } = require('./helpers/load-radio');
const RadioForMe = loadRadio();
const follow = RadioForMe._test.follow;

test('Проверка живости: HTML/captive portal и аудио', async function () {
	const server = http.createServer(function (req, res) {
		const p = req.url;
		if (p === '/audio') {
			res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
			res.end('ID3');
			return;
		}
		if (p === '/html') {
			res.writeHead(200, { 'Content-Type': 'text/html' });
			res.end('<html><body>portal</body></html>');
			return;
		}
		if (p === '/redir-audio') {
			res.writeHead(302, { Location: '/audio' });
			res.end();
			return;
		}
		if (p === '/redir-html') {
			res.writeHead(302, { Location: '/html' });
			res.end();
			return;
		}
		if (p === '/playlist') {
			res.writeHead(200, { 'Content-Type': 'text/plain' });
			res.end('#EXTM3U\n#EXTINF:-1,Test\nhttp://example.invalid/stream\n');
			return;
		}
		if (p === '/noct-html') {
			res.writeHead(200);
			res.end('<html><body>no type</body></html>');
			return;
		}
		if (p === '/noct-text') {
			res.writeHead(200);
			res.end('some plain text stream data '.repeat(5));
			return;
		}
		if (p === '/r302-noloc') {
			res.writeHead(302);
			res.end();
			return;
		}
		if (p === '/notfound') {
			res.writeHead(404);
			res.end('no');
			return;
		}
		if (p === '/hls') {
			res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
			res.end('#EXTM3U\n');
			return;
		}
		res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
		res.end('abc');
	});
	await new Promise(function (resolve) {
		server.listen(0, '127.0.0.1', resolve);
	});
	const base = 'http://127.0.0.1:' + server.address().port;
	const run = function (path, expected) {
		return new Promise(function (resolve, reject) {
			const timer = setTimeout(function () {
				reject(new Error('timeout: ' + path));
			}, 7000);
			follow(base + path, 0, function (ok) {
				clearTimeout(timer);
				assert.equal(ok, expected, path);
				resolve();
			}, 'test-agent');
		});
	};
	try {
		await run('/audio', true);
		await run('/html', false);
		await run('/redir-audio', true);
		await run('/redir-html', false);
		await run('/playlist', true);
		await run('/noct-html', false);
		await run('/noct-text', true);
		await run('/r302-noloc', false);
		await run('/notfound', false);
		await run('/hls', true);
	} finally {
		await new Promise(function (resolve) { server.close(resolve); });
	}
});
