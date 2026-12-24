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
	for (const lang of ['all', 'russian', 'foreign', 'instrumental']) {
		fs.writeFileSync(path.join(assetsDir, 'wave_' + lang + '.png'), 'base');
		for (const stars of [1, 2, 3]) {
			fs.writeFileSync(path.join(assetsDir, 'wave_rating_' + lang + '_' + stars + '.png'), 'rating');
		}
		for (const m of [1, 2, 3]) {
			for (const e of [1, 2, 3]) {
				fs.writeFileSync(path.join(assetsDir, 'wave_gauge_' + lang + '_' + m + '_' + e + '.png'), 'gauge');
			}
		}
	}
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
	async function run(spec) {
		calls.push(spec);
		if (onRun) await onRun(spec);
		if (delayMs) await new Promise(function (resolve) { setTimeout(resolve, delayMs); });
		fs.writeFileSync(spec.out, 'icon');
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
	async function serialRun(spec) {
		const out = spec.out;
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

test('иконка собирается из утверждённых слоёв: язык, звёзды, две шкалы и подпись Zvuk Headline', async function (t) {
	const env = setup(t);
	const fake = runner(0);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: env.fontPath, ffmpegRun: fake.run
	};
	const st = stream('Первый', 'fun');
	st.energy = 'energy';
	st.genres = {classical: true, instrumental: true};
	const twoGenres = [
		{name: 'classical', label: 'Классическая'},
		{name: 'instrumental', label: 'Инструментальная'}
	];
	await WaveIcons.buildAll({streams: [st]}, twoGenres, options);

	assert.equal(fake.calls.length, 1);
	const spec = fake.calls[0];
	assert.deepEqual(spec.inputs.map(function (p) { return path.basename(p); }),
		['wave_all.png', 'wave_rating_all_3.png', 'wave_gauge_all_3_3.png']);
	assert.match(spec.graph, /overlay=x=790:y=64/);
	assert.match(spec.graph, /overlay=x=88:y=572/);
	const draws = spec.graph.match(/drawtext=/g) || [];
	assert.equal(draws.length, 2, 'длинные жанры перенесены на две строки, у каждой свой drawtext');
	assert.match(spec.graph, /fontsize=72/);
	assert.match(spec.graph, /:x=\(w-text_w\)\/2:y=770/,
		'первая строка двухстрочной подписи центрируется с новым шагом 104 px');
	assert.match(spec.graph, /:x=\(w-text_w\)\/2:y=874/,
		'вторая строка отстоит от первой на 104 px, а не на прежние 86 px');
	assert.ok(!fs.readdirSync(env.iconsDir).some(function (f) { return f.startsWith('.wave_label_'); }),
		'временные текстовые файлы убраны после сборки');

	const cached = JSON.parse(fs.readFileSync(path.join(env.iconsDir, 'wave_0.json'), 'utf8'));
	assert.equal(cached.v, 9);
	assert.equal(cached.p, 3);
	assert.equal(cached.n, 3);
});

test('популярность выбирает одну, две или три звезды и сбрасывает кэш', async function (t) {
	const env = setup(t);
	const fake = runner(0);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: env.fontPath, ffmpegRun: fake.run
	};
	assert.equal(WaveIcons.starsFor({popular: '0'}), 3);
	assert.equal(WaveIcons.starsFor({popular: '1'}), 1);
	assert.equal(WaveIcons.starsFor({popular: 'null'}), 2);
	assert.equal(WaveIcons.starsFor({popular: null}), 2);
	assert.equal(WaveIcons.starsFor({}), 2);

	const data = {streams: [stream('Первый')]};
	await WaveIcons.buildAll(data, GENRES, options);
	assert.ok(fake.calls[0].inputs.some(function (p) { return p.endsWith('wave_rating_all_3.png'); }));
	data.streams[0].popular = '1';
	await WaveIcons.buildAll(data, GENRES, options);
	assert.equal(fake.calls.length, 2);
	assert.ok(fake.calls[1].inputs.some(function (p) { return p.endsWith('wave_rating_all_1.png'); }));
});

test('подпись Zvuk Headline: узкий шрифт умещает больше, а четвёртая строка даёт МИКС', function () {
	const genres = [
		{name: 'classical', label: 'Классическая'},
		{name: 'electronic', label: 'Электронная'},
		{name: 'instrumental', label: 'Инструментальная'},
		{name: 'soundtrack', label: 'Саундтреки'},
		{name: 'pop', label: 'Поп'},
		{name: 'rock', label: 'Рок'}
	];
	const st = {genres: {pop: true, rock: true}};
	assert.equal(WaveIcons.labelFor(st, genres), 'ПОП · РОК');
	st.genres = {classical: true, electronic: true, hip_hop: true};
	assert.equal(WaveIcons.labelFor(st, genres.concat([{name: 'hip_hop', label: 'Хип-хоп'}])),
		'КЛАССИЧЕСКАЯ\nЭЛЕКТРОННАЯ · ХИП-ХОП');
	st.genres = {classical: true, electronic: true, instrumental: true, soundtrack: true};
	assert.equal(WaveIcons.labelFor(st, genres), null);
});

test('лимит строк настраивается от 1 до 4; некорректное значение возвращает три', function () {
	const genres = [
		{name: 'easy_listening_ambient', label: 'Лёгкая · музыка · эмбиент'},
		{name: 'electronic', label: 'Электронная'},
		{name: 'instrumental_acoustic', label: 'Инструментальная'},
		{name: 'soundtrack', label: 'Саундтреки'}
	];
	const st = {genres: {easy_listening_ambient: true, electronic: true, instrumental_acoustic: true, soundtrack: true}};
	assert.equal(WaveIcons.labelFor(st, genres), null, 'в три строки подпись не помещается');
	assert.equal(WaveIcons.labelFor(st, genres, 4),
		'ЛЁГКАЯ · МУЗЫКА\nЭМБИЕНТ · ЭЛЕКТРОННАЯ\nИНСТРУМЕНТАЛЬНАЯ\nСАУНДТРЕКИ');
	assert.equal(WaveIcons.labelLinesLimit('4'), 4);
	assert.equal(WaveIcons.labelLinesLimit(4), 4);
	for (const bad of [undefined, null, '', 0, 5, 2.5, 'abc']) {
		assert.equal(WaveIcons.labelLinesLimit(bad), 3, String(bad));
	}
	for (const limit of [1, 2, 3]) assert.equal(WaveIcons.labelFor(st, genres, limit), null);
});

test('четыре строки: кегль 66 px, шаг 76 px, подпись не закрывает индикаторы и не обрезается', function (t) {
	const env = setup(t);
	fs.mkdirSync(env.iconsDir);
	const renderEnv = Object.assign({}, env, {idx: 0});
	const label = 'ЛЁГКАЯ · МУЗЫКА\nЭМБИЕНТ · ЭЛЕКТРОННАЯ\nИНСТРУМЕНТАЛЬНАЯ\nСАУНДТРЕКИ';
	const built = WaveIcons.compositionFor(WaveIcons.layersFor(stream('Первый')), label, renderEnv, true);
	try {
		const ys = Array.from(built.spec.graph.matchAll(/:y=(\d+)\[dt\d+\]/g),
			function (m) { return Number(m[1]); });
		assert.deepEqual(ys, [709, 785, 861, 937]);
		for (const size of built.spec.graph.matchAll(/fontsize=(\d+)/g)) assert.equal(Number(size[1]), 66);
		assert.equal(built.spec.graph.match(/drawtext=/g).length, 4);
		assert.ok(ys[0] > 698, 'первая строка ниже шкал');
		// У Zvuk Headline видимая высота строки заметно меньше кегля:
		// при 66 px последняя строка (y=937) видимо заканчивается около 990 px
		// и помещается в квадрат 1001 px. Проверяем по фактическому рендеру.
		assert.ok(ys[3] + 58 <= 1001, 'низ последней строки в пределах иконки');
	} finally {
		built.textFiles.forEach(function (file) { fs.rmSync(file, {force: true}); });
	}
});

test('смена лимита строк пересобирает подписи, не меняя фильтры и настройки одного потока', async function (t) {
	const env = setup(t);
	const fake = runner(0);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: env.fontPath, ffmpegRun: fake.run
	};
	const data = {streams: [stream('Первый')]};
	await WaveIcons.buildAll(data, GENRES, Object.assign({}, options, {maxLines: 3}));
	await WaveIcons.buildAll(data, GENRES, Object.assign({}, options, {maxLines: 3}));
	assert.equal(fake.calls.length, 1, 'тот же лимит использует кэш');
	await WaveIcons.buildAll(data, GENRES, Object.assign({}, options, {maxLines: 4}));
	assert.equal(fake.calls.length, 2, 'новый лимит меняет хеш и вызывает ffmpeg');
	assert.equal(JSON.parse(fs.readFileSync(path.join(env.iconsDir, 'wave_0.json'), 'utf8')).n, 4);
});

test('многословные жанры делятся точкой и переносятся по словам', function () {
	const genres = [
		{name: 'classical', label: 'Классическая'},
		{name: 'easy_listening_ambient', label: 'Лёгкая · музыка · эмбиент'},
		{name: 'folk_world_country', label: 'Фолк · мир · кантри'}
	];
	assert.equal(WaveIcons.labelFor({genres: {easy_listening_ambient: true}}, genres),
		'ЛЁГКАЯ · МУЗЫКА\nЭМБИЕНТ');
	assert.equal(WaveIcons.labelFor({genres: {folk_world_country: true}}, genres),
		'ФОЛК · МИР · КАНТРИ');
	assert.equal(WaveIcons.labelFor({genres: {easy_listening_ambient: true, folk_world_country: true}}, genres),
		'ЛЁГКАЯ · МУЗЫКА\nЭМБИЕНТ · ФОЛК · МИР\nКАНТРИ');
	assert.equal(WaveIcons.labelFor({genres: {classical: true, easy_listening_ambient: true}}, genres),
		'КЛАССИЧЕСКАЯ · ЛЁГКАЯ\nМУЗЫКА · ЭМБИЕНТ');
	for (const genresState of [
		{easy_listening_ambient: true},
		{easy_listening_ambient: true, folk_world_country: true},
		{classical: true, easy_listening_ambient: true}
	]) {
		const lines = WaveIcons.labelFor({genres: genresState}, genres).split('\n');
		assert.ok(lines.length <= 3);
		for (const line of lines) {
			assert.doesNotMatch(line, /^·|·$/u, 'точка не должна висеть на переносе');
		}
	}
});

test('подписи из одной, двух и трёх строк центрируются с шагом 104 px', function (t) {
	const env = setup(t);
	fs.mkdirSync(env.iconsDir);
	const renderEnv = Object.assign({}, env, {idx: 0});
	const layers = WaveIcons.layersFor(stream('Первый'));
	const cases = [
		['ПОП', [822]],
		['ПОП · РОК\nСАУНДТРЕКИ', [770, 874]],
		['КЛАССИЧЕСКАЯ\nЭЛЕКТРОННАЯ\nИНСТРУМЕНТАЛЬНАЯ', [718, 822, 926]]
	];
	for (const item of cases) {
		const built = WaveIcons.compositionFor(layers, item[0], renderEnv, true);
		try {
			const ys = Array.from(built.spec.graph.matchAll(/:y=(\d+)\[dt\d+\]/g),
				function (m) { return Number(m[1]); });
			assert.deepEqual(ys, item[1], item[0]);
			for (let i = 1; i < ys.length; i++) {
				assert.equal(ys[i] - ys[i - 1], 104, 'межстрочный шаг должен быть 104 px');
			}
		} finally {
			built.textFiles.forEach(function (file) { fs.rmSync(file, {force: true}); });
		}
	}
});

test('без шрифта собирается карточка с настоящими слоями, но без подписи', async function (t) {
	const env = setup(t);
	const fake = runner(0);
	const options = {
		assetsDir: env.assetsDir, iconsDir: env.iconsDir,
		fontPath: path.join(env.dir, 'missing.ttf'), ffmpegRun: fake.run
	};
	await WaveIcons.buildAll({streams: [stream('Первый')]}, GENRES, options);

	assert.equal(fake.calls.length, 1);
	assert.equal(path.basename(fake.calls[0].out), 'wave_0.png');
	assert.match(fake.calls[0].graph, /overlay=x=790:y=64/);
	assert.match(fake.calls[0].graph, /overlay=x=88:y=572/);
	assert.doesNotMatch(fake.calls[0].graph, /drawtext/);
	assert.ok(fs.existsSync(path.join(env.iconsDir, 'wave_0.png')));
	assert.ok(!fs.existsSync(path.join(env.iconsDir, 'wave_0.json')), 'неполный рендер не кэшируется');
});
