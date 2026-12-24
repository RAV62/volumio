'use strict';

// Локальный потоковый прокси для подписанных FLAC/AAC/MP3-ссылок Яндекса.
// Слушает только loopback: снаружи устройства прокси недоступен.
// Главная задача — подставить Content-Type, который понимает MPD, и при
// необходимости расшифровать encraw-поток. Заодно прокси не даёт превратить
// плагин в открытый релей: принимаются только HTTPS-ссылки на домены Яндекса.
var http = require('http');
var https = require('https');
var crypto = require('crypto');
var stream = require('stream');

var HOST = '127.0.0.1';
var PORT = Number(process.env.YANDEX_MUSIC_PROXY_PORT) || 6601;
var UPSTREAM_TIMEOUT_MS = 15000;
var CONTENT_TYPES = Object.freeze({
	'flac': 'audio/flac',
	'flac-mp4': 'audio/mp4',
	'mp3': 'audio/mpeg',
	'aac': 'audio/x-aac',
	'aac-mp4': 'audio/mp4'
});

function isAllowedUpstreamUrl(value) {
	var parsed;
	try {
		parsed = new URL(String(value));
	} catch (e) {
		return false;
	}
	if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
		return false;
	}
	var hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
	if (hostname !== 'yandex.net' && !hostname.endsWith('.yandex.net')) {
		return false;
	}
	if (parsed.port && parsed.port !== '443') {
		return false;
	}
	return true;
}

function contentTypeFor(codec) {
	return CONTENT_TYPES[String(codec || '').toLowerCase()] || null;
}

function parseStreamRequest(rawUrl, method) {
	if (method !== 'GET' && method !== 'HEAD') {
		return { error: 'method_not_allowed', status: 405 };
	}
	var parsed;
	try {
		parsed = new URL(String(rawUrl), 'http://' + HOST + ':' + PORT);
	} catch (e) {
		return { error: 'bad_request', status: 400 };
	}
	if (parsed.pathname !== '/') {
		return { error: 'not_found', status: 404 };
	}
	var codec = String(parsed.searchParams.get('codec') || '').toLowerCase();
	if (!contentTypeFor(codec)) {
		return { error: 'bad_codec', status: 400 };
	}
	var transport = String(parsed.searchParams.get('transport') || '').toLowerCase();
	if (transport !== 'raw' && transport !== 'encraw') {
		return { error: 'bad_transport', status: 400 };
	}
	var key = String(parsed.searchParams.get('key') || '');
	if (transport === 'encraw' && !/^[0-9a-f]{32}$/i.test(key)) {
		return { error: 'bad_key', status: 400 };
	}
	var upstreamUrl = parsed.searchParams.get('url') || '';
	if (upstreamUrl.length > 4096 || !isAllowedUpstreamUrl(upstreamUrl)) {
		return { error: 'bad_upstream_url', status: 400 };
	}
	return {
		codec: codec,
		transport: transport,
		key: transport === 'encraw' ? key : null,
		upstreamUrl: upstreamUrl
	};
}

function buildProxyUrl(port, info) {
	var params = new URLSearchParams({
		codec: String(info.codec || ''),
		transport: String(info.transport || 'raw'),
		key: info.transport === 'encraw' && info.key ? String(info.key) : '',
		url: String(info.url || ''),
		ext: info.ext || ''
	});
	return 'http://' + HOST + ':' + (port || PORT) + '/?' + params.toString();
}

function responseError(res, status, text) {
	if (res.headersSent) {
		res.destroy();
		return;
	}
	res.statusCode = status;
	res.setHeader('Content-Type', 'text/plain; charset=utf-8');
	res.setHeader('Cache-Control', 'no-store');
	res.end(text);
}

function Proxy(logger, options) {
	this.logger = logger || console;
	this.port = (options && options.port !== undefined) ? options.port : PORT;
	this.host = (options && options.host) || HOST;
	this.server = null;
}

Proxy.prototype._logError = function (message, err) {
	try {
		var text = 'YANDEX_MUSIC proxy: ' + message +
			(err && err.code ? ' (' + err.code + ')' : '');
		if (err && err.stack) {
			this.logger.error(text, err);
		} else {
			this.logger.error(text);
		}
	} catch (e) { /* логирование не должно ронять сервис */ }
};

Proxy.prototype._handle = function (req, res) {
	var self = this;
	var request = parseStreamRequest(req.url, req.method);
	if (request.error) {
		if (request.status === 405) {
			res.setHeader('Allow', 'GET, HEAD');
		}
		responseError(res, request.status, request.error);
		return;
	}

	var headers = {
      'User-Agent': 'YandexMusicVolumio/0.4.4',
		'Accept': '*/*'
	};
	// Range нужен ffprobe и MPD для перемотки/чтения заголовка потока.
	if (req.headers.range) {
		headers.Range = req.headers.range;
	}

	var upstream;
	var finished = false;
	function failUpstream(err) {
		if (finished) {
			return;
		}
		finished = true;
		self._logError('upstream error', err);
		responseError(res, 502, 'upstream_error');
	}

	try {
		upstream = https.request(request.upstreamUrl, {
			method: req.method,
			headers: headers
		}, function (upstreamRes) {
			if (res.destroyed) {
				upstreamRes.destroy();
				return;
			}
			if (upstreamRes.statusCode < 200 || upstreamRes.statusCode >= 300) {
				var status = upstreamRes.statusCode;
				upstreamRes.resume();
				if (!finished) {
					finished = true;
					self._logError('upstream HTTP ' + status);
					responseError(res, 502, 'upstream_http_' + status);
				}
				return;
			}
			if (finished) {
				upstreamRes.destroy();
				return;
			}
			finished = true;

			var responseHeaders = {
				'Content-Type': contentTypeFor(request.codec),
				'Cache-Control': 'no-store'
			};
			['content-length', 'content-range', 'accept-ranges', 'last-modified', 'etag'].forEach(function (name) {
				if (upstreamRes.headers[name] !== undefined) {
					responseHeaders[name] = upstreamRes.headers[name];
				}
			});
			try {
				res.writeHead(upstreamRes.statusCode, responseHeaders);
			} catch (e) {
				upstreamRes.destroy();
				res.destroy();
				return;
			}
			if (req.method === 'HEAD') {
				upstreamRes.resume();
				res.end();
				return;
			}

			var streams = [upstreamRes];
			if (request.key) {
				// AES-128-CTR в Yandex-потоке начинается со счётчика 0.
				streams.push(crypto.createDecipheriv('aes-128-ctr', Buffer.from(request.key, 'hex'), Buffer.alloc(16)));
			}
			streams.push(res);
			stream.pipeline.apply(stream, streams.concat(function (err) {
				if (err && !res.writableEnded) {
					res.destroy();
				}
			}));
		});
	} catch (e) {
		failUpstream(e);
		return;
	}

	upstream.setTimeout(UPSTREAM_TIMEOUT_MS, function () {
		upstream.destroy(new Error('upstream timeout'));
	});
	upstream.on('error', failUpstream);
	res.on('close', function () {
		if (!res.writableEnded && !finished) {
			finished = true;
			upstream.destroy();
			return;
		}
		// После начала потоковой передачи закрытие клиента отменяет чтение CDN.
		if (!upstream.destroyed) {
			upstream.destroy();
		}
	});
	req.on('error', function () {
		if (!upstream.destroyed) {
			upstream.destroy();
		}
	});
	req.resume();
	upstream.end();
};

Proxy.prototype.start = function () {
	var self = this;
	if (self.server) {
		return Promise.resolve(self.server);
	}

	var server = http.createServer(function (req, res) {
		self._handle(req, res);
	});
	self.server = server;
	return new Promise(function (resolve) {
		var settled = false;
		function done(ok) {
			if (settled) {
				return;
			}
			settled = true;
			resolve(ok ? server : null);
		}
		server.once('listening', function () {
			done(true);
		});
		server.on('error', function (err) {
			if (self.server === server) {
				self.server = null;
			}
			self._logError('listen error', err);
			done(false);
		});
		try {
			server.listen(self.port, self.host);
		} catch (e) {
			if (self.server === server) {
				self.server = null;
			}
			self._logError('listen error', e);
			done(false);
		}
	});
};

Proxy.prototype.stop = function () {
	var self = this;
	if (!self.server) {
		return;
	}
	var server = self.server;
	self.server = null;
	try {
		if (typeof server.closeAllConnections === 'function') {
			server.closeAllConnections();
		}
		server.close();
	} catch (e) {
		self._logError('stop error', e);
	}
};

Proxy.HOST = HOST;
Proxy.PORT = PORT;
Proxy.isAllowedUpstreamUrl = isAllowedUpstreamUrl;
Proxy.contentTypeFor = contentTypeFor;
Proxy.parseStreamRequest = parseStreamRequest;
Proxy.buildProxyUrl = buildProxyUrl;

module.exports = Proxy;
