'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');

const { loadRadio } = require('./helpers/load-radio');
const RadioForMe = loadRadio();
const T = RadioForMe._test;

function makeDeflateZip(name, data) {
	const comp = zlib.deflateRawSync(data);
	const nameBuf = Buffer.from(name, 'utf8');
	const crc = T.crc32(data);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0);
	local.writeUInt16LE(20, 4);
	local.writeUInt16LE(0, 6);
	local.writeUInt16LE(8, 8);
	local.writeUInt32LE(crc, 14);
	local.writeUInt32LE(comp.length, 18);
	local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(nameBuf.length, 26);
	const cd = Buffer.alloc(46);
	cd.writeUInt32LE(0x02014b50, 0);
	cd.writeUInt16LE(20, 4);
	cd.writeUInt16LE(20, 6);
	cd.writeUInt16LE(0, 8);
	cd.writeUInt16LE(8, 10);
	cd.writeUInt32LE(crc, 16);
	cd.writeUInt32LE(comp.length, 20);
	cd.writeUInt32LE(data.length, 24);
	cd.writeUInt16LE(nameBuf.length, 28);
	cd.writeUInt32LE(0, 42);
	const cdBuf = Buffer.concat([cd, nameBuf]);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(1, 8);
	eocd.writeUInt16LE(1, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(30 + nameBuf.length + comp.length, 16);
	return { zip: Buffer.concat([local, nameBuf, comp, cdBuf, eocd]), dataOffset: 30 + nameBuf.length };
}

test('ZIP: валидный store и данные', function () {
	const zip = T.makeZip([
		{ name: 'images/test.png', data: Buffer.from('PNGDATA') },
		{ name: 'stations.json', data: Buffer.from('{"stations":[]}') }
	]);
	const entries = T.readZipEntries(zip);
	assert.ok(Array.isArray(entries));
	assert.equal(entries.length, 2);
	assert.equal(entries[0].data.toString('utf8'), 'PNGDATA');
	assert.equal(entries[1].data.toString('utf8'), '{"stations":[]}');
});

test('ZIP: битый CRC отклоняется', function () {
	const zip = T.makeZip([{ name: 'images/test.png', data: Buffer.from('PNGDATA') }]);
	const bad = Buffer.from(zip);
	const pos = bad.indexOf(Buffer.from('PNGDATA'));
	assert.ok(pos > 0);
	bad[pos] ^= 0xff;
	assert.equal(T.readZipEntries(bad), null);
});

test('ZIP: лимит размера записи', function () {
	const zip = T.makeZip([{ name: 'x', data: Buffer.from('x') }]);
	const bad = Buffer.from(zip);
	const cd = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
	assert.ok(cd > 0);
	bad.writeUInt32LE(T.MAX_ZIP_ENTRY_UNCOMPRESSED + 1, cd + 24);
	assert.equal(T.readZipEntries(bad), null);
});

test('ZIP: лимит размера архива', function () {
	assert.equal(T.readZipEntries({ length: T.MAX_ZIP_FILE_BYTES + 1 }), null);
});

test('ZIP: deflate распаковывается', function () {
	const text = 'hello deflate '.repeat(50);
	const made = makeDeflateZip('x.txt', Buffer.from(text));
	const entries = T.readZipEntries(made.zip);
	assert.ok(Array.isArray(entries));
	assert.equal(entries[0].data.toString('utf8'), text);
});

test('ZIP: обрезанный архив отклоняется', function () {
	const zip = T.makeZip([{ name: 'x', data: Buffer.from('x') }]);
	assert.equal(T.readZipEntries(zip.slice(0, 20)), null);
});

test('ZIP: читатель манифеста проверяет CRC', function () {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rfm-manifest-'));
	const file = path.join(dir, 'test.zip');
	const zip = T.makeZip([{
		name: 'manifest.json',
		data: Buffer.from(JSON.stringify({
			format: 'radio-for-me-archive',
			created: '2026-01-01T00:00:00.000Z'
		}))
	}, {
		name: 'images/x.png',
		data: Buffer.from('PNG')
	}]);
	try {
		fs.writeFileSync(file, zip);
		const m = T.readZipManifestFile(file);
		assert.ok(m && m.ok);
		const bad = Buffer.from(zip);
		const pos = bad.indexOf(Buffer.from('radio-for-me-archive'));
		bad[pos] ^= 0xff;
		fs.writeFileSync(file, bad);
		assert.equal(T.readZipManifestFile(file), null);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
