'use strict';

const path = require('path');
const Module = require('module');

function loadCatalog() {
	const fakeKew = {
		defer: function () {
			const d = { promise: Promise.resolve() };
			d.resolve = function (v) { d.promise = Promise.resolve(v); };
			d.reject = function (e) { d.promise = Promise.reject(e); };
			return d;
		},
		resolve: function (v) { return Promise.resolve(v); },
		reject: function (e) { return Promise.reject(e); }
	};
	const original = Module._load;
	Module._load = function (request) {
		if (request === '/volumio/node_modules/kew') return fakeKew;
		return original.apply(this, arguments);
	};
	try {
		const target = path.resolve(__dirname, '../../plugins/bookworm-catalog/index.js');
		delete require.cache[require.resolve(target)];
		return require(target);
	} finally {
		Module._load = original;
	}
}

module.exports = { loadCatalog: loadCatalog };
