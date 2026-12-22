'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const WaveIcons = require('../plugins/sberzvuk/wave_icons');

const GENRES = [{name: 'pop', label: 'Поп'}, {name: 'rock', label: 'Рок'}];

function setup(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zvuk-wave-'));
	const assetsDir = path.join(dir, 'assets');
	const iconsDir = path.join(dir, 'icons');
	fs.mkdirSync(assetsDir);
	fs.writeFileSync(path.join(assetsDir, 'wave_all.png'), 'base');
	const fontPath = path.join(dir, 'font.ttf');
	fs.writeFileSync(fontPath, 'test-font');
	t.after(function () { fs.rmSync(dir, {recursive: true, force: true}); });
	return {assetsDir: assetsDir, iconsDir: iconsDir, fontPath: fontPath, dir: dir};
}

function stream(name, mood) {
	return {
		name: name, langvocal: 'all', popular: '0', mood: mood || 'neutral', energy: 'neutral',
		genres: {pop: true, rock: false}
	};
}

function runner(delayMs, onRun) {
	const calls = [];
	async function run(src, vf, out) {
		calls.push({src: src, vf: vf, out: out});
		if (onRun) await onRun(src, vf, out);
		if (delayMs) await new Promise(function (resolve) { setTimeout(resolve, delayMs); });
		fs.writeFileSync(out, 'icon');
		return true;
	}
	return {calls: calls, run: run};
}

test('иконки потоков строятся асинхронно: таймеры и heartbeat работают во время ffmpeg', async function (t) {
	const env = setup(t);
	let release;
	const gate = new Promise(function (resolve) { release = resolve; });
	let entered = false;
	const fake = runner(0, async function () { entered = true; await gate; });
	let ticks = 0;
	const timer = setInterval(function () { ticks++; }, 10);
	let task;
	try {
		task = WaveIcons.buildAll({streams: [stream('Поток 1')]}, GENRES, {
			assetsDir: env.assetsDir, iconsDir: env.iconsDir,
			fontPath: env.fontPath, ffmpegRun: fake.run
		});
		assert.ok(task instanceof Promise);
		await new Promise(function (resolve) { setTimeout(resolve, 60); });
		assert.equal(entered, true);
		assert.ok(ticks >= 3, 'event loop должен продолжать работать, пока идёт ffmpeg');
		assert.equal(fake.calls.length, 1);
	} finally {
		clearInterval(timer);
		release();
	}
	await task;
	assert.ok(fs.existsSync(path.join(env.iconsDir, 'wave_0.png')));
	assert.ok(fs.existsSync(path.join(env.iconsDir, 'wave_0.json')));
});

test('неизменённая иконка не запускает ffmpeg, изменённая пересобирается', async function (t) {
	const env = setup(t);
	const fake = runner(0);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: env.fontPath, ffmpegRun: fake.run
	};
	const data = {streams: [stream('Поток 1')]};

	await WaveIcons.buildAll(data, GENRES, options);
	assert.equal(fake.calls.length, 1);
	assert.ok(fs.existsSync(path.join(env.iconsDir, 'wave_0.png')));
	assert.equal(JSON.parse(fs.readFileSync(path.join(env.iconsDir, 'wave_0.json'), 'utf8')).m, 'neutral');

	await WaveIcons.buildAll(data, GENRES, options);
	assert.equal(fake.calls.length, 1, 'совпавший хеш позволяет пропустить ffmpeg');

	data.streams[0].mood = 'fun';
	await WaveIcons.buildAll(data, GENRES, options);
	assert.equal(fake.calls.length, 2);
	assert.equal(JSON.parse(fs.readFileSync(path.join(env.iconsDir, 'wave_0.json'), 'utf8')).m, 'fun');
});

test('очередь не запускает два ffmpeg одновременно и убирает иконки удалённых потоков', async function (t) {
	const env = setup(t);
	const fake = runner(20);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: env.fontPath, ffmpegRun: fake.run
	};

	await WaveIcons.buildAll({streams: [stream('Первый'), stream('Второй', 'sad')]}, GENRES, options);
	assert.ok(fs.existsSync(path.join(env.iconsDir, 'wave_1.png')));
	await WaveIcons.buildAll({streams: [stream('Первый')]}, GENRES, options);
	assert.ok(!fs.existsSync(path.join(env.iconsDir, 'wave_1.png')));
	assert.ok(!fs.existsSync(path.join(env.iconsDir, 'wave_1.json')));

	let active = 0;
	let maxActive = 0;
	let calls = 0;
	async function serialRun(src, vf, out) {
		active++;
		maxActive = Math.max(maxActive, active);
		calls++;
		await new Promise(function (resolve) { setTimeout(resolve, 15); });
		fs.writeFileSync(out, 'icon');
		active--;
		return true;
	}
	const serialOptions = Object.assign({}, options, {ffmpegRun: serialRun});
	const first = WaveIcons.buildAll({streams: [stream('Первый', 'sad')]}, GENRES, serialOptions);
	const second = WaveIcons.buildAll({streams: [stream('Первый', 'fun')]}, GENRES, serialOptions);
	await Promise.all([first, second]);
	assert.equal(calls, 2);
	assert.equal(maxActive, 1, 'ffmpeg должен запускаться только по одному');
	assert.equal(JSON.parse(fs.readFileSync(path.join(env.iconsDir, 'wave_0.json'), 'utf8')).m, 'fun');
});
