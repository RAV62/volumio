'use strict';

// В CI нет /volumio/node_modules/kew. Подменяем только этот require,
// чтобы загрузить настоящий index.js плагина и проверить его чистые функции.

const path = require('path');
const Module = require('module');

function loadRadio() {
	const fakeKew = {
		defer: function () {
			const d = { promise: Promise.resolve() };
			d.resolve = function (v) { d.promise = Promise.resolve(v); };
			d.reject = function (e) { d.promise = Promise.reject(e); };
			return d;
		},
		resolve: function (v) { return Promise.resolve(v); },
		reject: function (e) { return Promise.reject(e); },
		all: function (a) { return Promise.all(a); }
	};
	const original = Module._load;
	Module._load = function (request, parent, isMain) {
		if (request === '/volumio/node_modules/kew') return fakeKew;
		return original.apply(this, arguments);
	};
	try {
		const target = path.resolve(__dirname, '../../plugins/radio-for-me/index.js');
		delete require.cache[require.resolve(target)];
		return require(target);
	} finally {
		Module._load = original;
	}
}

module.exports = { loadRadio: loadRadio };
