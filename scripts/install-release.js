'use strict';

// Установщик релизного ZIP без unzip/curl/python.
// Запускается из Node:
//   PLUGIN=radio-for-me node -e "fetch(.../scripts/install-release.js)..."
// Скачивает ZIP из GitHub Releases и распаковывает его в текущую папку.

(async function () {
	const fs = require('fs');
	const path = require('path');
	const zlib = require('zlib');
	const plugin = String(process.env.PLUGIN || '').trim();
	if (!/^[a-z0-9_-]+$/.test(plugin)) {
		throw new Error('Укажите PLUGIN=radio-for-me, sberzvuk, yandex_music, boot-tuner, bluetooth-audio или bookworm-catalog');
	}
	const url = 'https://github.com/RAV62/volumio/releases/download/' +
		plugin + '-latest/' + plugin + '.zip';
	console.log('Скачиваю ' + url);
	const res = await fetch(url, { redirect: 'follow' });
	if (!res.ok) throw new Error('HTTP ' + res.status);
	const buf = Buffer.from(await res.arrayBuffer());
	if (buf.length < 22 || buf.length > 128 * 1024 * 1024) {
		throw new Error('Недопустимый размер архива: ' + buf.length);
	}

	let eocd = -1;
	const from = Math.max(0, buf.length - 65557);
	for (let i = buf.length - 22; i >= from; i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
	}
	if (eocd === -1) throw new Error('Архив не является ZIP');
	const count = buf.readUInt16LE(eocd + 10);
	if (count < 1 || count > 4096) throw new Error('Недопустимое число файлов в архиве');

	const root = process.cwd();
	const rootAbs = path.resolve(root);
	let p = buf.readUInt32LE(eocd + 16);
	let extracted = 0;

	for (let i = 0; i < count; i++) {
		if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
			throw new Error('Повреждён центральный каталог ZIP');
		}
		const method = buf.readUInt16LE(p + 10);
		const compSize = buf.readUInt32LE(p + 20);
		const uncompSize = buf.readUInt32LE(p + 24);
		const nameLen = buf.readUInt16LE(p + 28);
		const extraLen = buf.readUInt16LE(p + 30);
		const commentLen = buf.readUInt16LE(p + 32);
		const localOff = buf.readUInt32LE(p + 42);
		const recEnd = p + 46 + nameLen + extraLen + commentLen;
		if (recEnd > buf.length || nameLen === 0) throw new Error('Повреждён ZIP');
		const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
		if (name.indexOf('\0') !== -1 || name.charAt(0) === '/' ||
			name.split('/').indexOf('..') !== -1) {
			throw new Error('Недопустимый путь в ZIP: ' + name);
		}
		if (uncompSize > 64 * 1024 * 1024) throw new Error('Слишком большой файл: ' + name);
		if (name.charAt(name.length - 1) === '/') {
			fs.mkdirSync(path.join(rootAbs, name), { recursive: true });
			p = recEnd;
			continue;
		}
		if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) {
			throw new Error('Повреждён локальный заголовок: ' + name);
		}
		const lNameLen = buf.readUInt16LE(localOff + 26);
		const lExtraLen = buf.readUInt16LE(localOff + 28);
		const dataStart = localOff + 30 + lNameLen + lExtraLen;
		if (dataStart + compSize > buf.length) throw new Error('Обрезан файл: ' + name);
		const raw = buf.slice(dataStart, dataStart + compSize);
		let data;
		if (method === 0) {
			data = raw;
		} else if (method === 8) {
			data = zlib.inflateRawSync(raw, { maxOutputLength: 64 * 1024 * 1024 });
		} else {
			throw new Error('Неподдерживаемый метод сжатия: ' + method);
		}
		if (data.length !== uncompSize) throw new Error('Неверный размер файла: ' + name);
		const dest = path.resolve(rootAbs, name);
		if (dest.indexOf(rootAbs + path.sep) !== 0) throw new Error('Путь вне папки: ' + name);
		fs.mkdirSync(path.dirname(dest), { recursive: true });
		fs.writeFileSync(dest, data);
		if (/\.sh$/i.test(name)) {
			try { fs.chmodSync(dest, 0o755); } catch (e) {}
		}
		extracted++;
		p = recEnd;
	}
	console.log('Готово: ' + extracted + ' файлов, папка ' + plugin);
	console.log('Дальше: cd ' + plugin + ' && volumio plugin install');
})().catch(function (e) {
	console.error('Ошибка установки: ' + (e && e.message ? e.message : e));
	process.exit(1);
});
