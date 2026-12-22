'use strict';
// v0.0.95: генератор иконок потоков «Мой поток».
// База — по langvocal (глобус/флаги/флаг РФ/винил), полоски — по mood (левая
// колонка, зелёные) и energy (правая, оранжевые), подпись жанров — по правилам владельца:
// все выбранные жанры помещаются в три строки — перечисление;
// не помещается хотя бы одна буква — МИКС. Строки центрируются по горизонтали.
// Логотип станции не трогается: перекрашиваются только полоски.

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const FFMPEG = '/usr/bin/ffmpeg';
const ASSETS_DIR = path.join(__dirname, 'assets');
const ICONS_DIR = path.join(__dirname, 'icons');
const FONT_PATH = path.join(__dirname, 'fonts', 'DejaVuSans-Bold.ttf');

const BASES = {
  all: 'wave_all.png',
  foreign: 'wave_foreign.png',
  russian: 'wave_russian.png',
  instrumental: 'wave_instrumental.png'
};

// Прямоугольники полосок [x0, y0, x1, y1] — замер по подложкам 1001x1001.
// Левая колонка: малая, средняя, большая. Правая — зеркально.
// Прямоугольники сняты с подложек 1001x1001 программным замером (v0.0.95):
// серое ядро #D9DADA, запас 1px на мягкий край. Левая колонка: малая, средняя,
// большая. Правая — зеркально: рост полосок от внешнего края к центру.
const BARS_L = [[53,380,91,483],[110,323,149,532],[169,260,208,591]];
const BARS_R = [[915,380,954,483],[858,323,896,532],[798,260,837,592]];

const MOOD_LEVEL = { sad: 1, neutral: 2, fun: 3 };
const ENERGY_LEVEL = { calm: 1, neutral: 2, energy: 3 };

const FONT_SIZE = 64;
const FIELD_W = 880;   // ширина текстового поля
const TEXT_Y = 700;    // верх первой строки подписи
const LINE_SPACING = 14;
const TEXT_COLOR = '0x5B5B5B';
const MAX_LABEL_LINES = 3;

// Ширины букв DejaVu Sans Bold 64px — перенос считается без рендера
const GLYPH_W = {"А":49.5,"Б":48.8,"В":48.8,"Г":40.8,"Д":57.0,"Е":43.7,"Ё":43.7,"Ж":78.3,"З":45.5,"И":53.6,"Й":53.6,"К":52.3,"Л":53.2,"М":63.7,"Н":53.6,"О":54.4,"П":53.6,"Р":46.9,"С":47.0,"Т":43.7,"У":49.3,"Ф":63.5,"Х":49.3,"Ц":59.4,"Ч":51.7,"Ш":79.1,"Щ":84.8,"Ъ":60.1,"Ы":66.3,"Ь":48.8,"Э":47.0,"Ю":75.1,"Я":49.3,"0":44.5,"1":44.5,"2":44.5,"3":44.5,"4":44.5,"5":44.5,"6":44.5,"7":44.5,"8":44.5,"9":44.5," ":22.3,"·":24.3,",":24.3,"/":23.4};

function textWidth(s) {
  let w = 0;
  for (const ch of s) { w += (GLYPH_W[ch] !== undefined ? GLYPH_W[ch] : GLYPH_W['?'] || 42); }
  return w;
}

// Подпись жанров: null → МИКС
function labelFor(st, WAVE_GENRES) {
  if (!WAVE_GENRES || !WAVE_GENRES.length) return 'МИКС';
  const words = [];
  WAVE_GENRES.forEach(function (g) {
    if (st && st.genres && st.genres[g.name]) words.push(String(g.label).toUpperCase());
  });
  if (!words.length) return 'МИКС';
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const cand = cur ? cur + ' · ' + words[i] : words[i];
    if (textWidth(cand) <= FIELD_W) { cur = cand; continue; }
    if (!cur) return null;                 // одно слово шире поля
    lines.push(cur);
    if (lines.length >= MAX_LABEL_LINES) return null; // в три строки не влезает
    cur = words[i];
    if (textWidth(cur) > FIELD_W) return null;
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
}

// Перекраска одного прямоугольника: альфа по «серости» пикселя,
// ядро полоски (#D9DADA) уходит в цвет колонки C, края — плавно
// v0.0.99: левая колонка (Настроение) — зелёный RGB(81,178,135), правая
// колонка (Энергия) — оранжевый. Цвета заданы владельцем.
const MOOD_GREEN = { r: 81, g: 178, b: 135 };
const ENERGY_ORANGE = { r: 255, g: 107, b: 0 };

function geqFor(r, C) {
  const x0 = r[0], y0 = r[1], x1 = r[2], y1 = r[3];
  const A = 'clip((255-min(min(r(X,Y),g(X,Y)),b(X,Y)))/38,0,1)';
  function ch(target, ref) {
    return "if(between(X," + x0 + "," + x1 + ")*between(Y," + y0 + "," + y1 + ")," + target + "*" + A + "+" + ref + "*(1-" + A + ")," + ref + ")";
  }
  return "geq=r='" + ch(C.r, 'r(X,Y)') + "':g='" + ch(C.g, 'g(X,Y)') + "':b='" + ch(C.b, 'b(X,Y)') + "'";
}

function barFilter(st) {
  const ml = MOOD_LEVEL[st.mood] !== undefined ? MOOD_LEVEL[st.mood] : 2;
  const el = ENERGY_LEVEL[st.energy] !== undefined ? ENERGY_LEVEL[st.energy] : 2;
  const parts = ['format=rgb24'];
  for (let i = 0; i < ml; i++) parts.push(geqFor(BARS_L[i], MOOD_GREEN));
  for (let j = 0; j < el; j++) parts.push(geqFor(BARS_R[j], ENERGY_ORANGE));
  return parts.join(',');
}

// v0.1.42: запуск ffmpeg только асинхронно. Раньше spawnSync блокировал
// event loop на всё время перекодирования (несколько секунд на поток), и
// таймеры тостов в Radio for Me / ZVUK не могли продлить сообщение.
function ffmpegRun(src, vf, out) {
  return new Promise(function (resolve) {
    let done = false;
    function finish(ok) {
      if (done) return;
      done = true;
      resolve(ok);
    }
    let child;
    try {
      child = cp.spawn(FFMPEG, ['-y', '-loglevel', 'error', '-i', src, '-vf', vf, out], {
        stdio: ['ignore', 'ignore', 'ignore']
      });
    } catch (e) {
      finish(false);
      return;
    }
    let timedOut = false;
    const timer = setTimeout(function () {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch (e) { /* процесс уже завершён */ }
    }, 20000);
    child.on('error', function () {
      clearTimeout(timer);
      finish(false);
    });
    child.on('close', function (code) {
      clearTimeout(timer);
      finish(!timedOut && code === 0);
    });
  });
}

async function buildOne(idx, st, WAVE_GENRES, env) {
  const base = BASES[st && st.langvocal] || BASES.all;
  const src = path.join(env.assetsDir, base);
  if (!fs.existsSync(src)) return;
  const out = path.join(env.iconsDir, 'wave_' + idx + '.png');
  const hashFile = path.join(env.iconsDir, 'wave_' + idx + '.json');
  const label = labelFor(st, WAVE_GENRES) || 'МИКС';
  const params = JSON.stringify({ v: 4, l: st && st.langvocal, m: st && st.mood, e: st && st.energy, t: label });
  try {
    if (fs.existsSync(out) && fs.existsSync(hashFile) && fs.readFileSync(hashFile, 'utf8') === params) return;
  } catch (e) { /* best-effort */ }

  const hasFont = fs.existsSync(env.fontPath);
  // v0.0.95: каждая строка — свой drawtext со своим центрированием
  // (общий drawtext центрирует блок, и вторая строка уводит первую влево)
  const tfs = [];
  let vf = barFilter(st);
  if (hasFont) {
    label.split('\n').forEach(function (ln, li) {
      const tf = path.join(env.iconsDir, '.wave_label_' + idx + '_' + li + '.txt');
      fs.writeFileSync(tf, ln);
      tfs.push(tf);
      vf += ",drawtext=fontfile='" + env.fontPath + "':textfile='" + tf + "':fontsize=" + FONT_SIZE +
        ":fontcolor=" + TEXT_COLOR + ":x=(w-text_w)/2:y=" + (TEXT_Y + li * (FONT_SIZE + LINE_SPACING));
    });
  }
  try {
    let fullOk = false;
    if (hasFont) {
      fullOk = await env.run(src, vf, out);
    }
    if (!fullOk) {
      // drawtext может отсутствовать в сборке ffmpeg — собираем без подписи
      const barsOk = await env.run(src, barFilter(st), out);
      if (!barsOk) {
        // совсем без полосок — логотип цел
        fs.copyFileSync(src, out);
      }
    }
    // Не кэшируем частичный результат (без подписи) и копию исходника:
    // при следующем запуске генерация должна повториться. Старый .json
    // тоже убираем, иначе он может скрыть неудачную попытку.
    if (fullOk && fs.existsSync(out)) {
      try { fs.writeFileSync(hashFile, params); } catch (e) { /* best-effort */ }
    } else {
      try { if (fs.existsSync(hashFile)) { fs.unlinkSync(hashFile); } } catch (e) { /* best-effort */ }
    }
  } finally {
    tfs.forEach(function (tf) { try { if (fs.existsSync(tf)) fs.unlinkSync(tf); } catch (e) { /* best-effort */ } });
  }
}

async function buildAllNow(data, WAVE_GENRES, options) {
  if (!data || !Array.isArray(data.streams) || !data.streams.length) return;
  const opts = options || {};
  const env = {
    assetsDir: opts.assetsDir || ASSETS_DIR,
    iconsDir: opts.iconsDir || ICONS_DIR,
    fontPath: opts.fontPath || FONT_PATH,
    run: opts.ffmpegRun || ffmpegRun
  };
  if (!fs.existsSync(path.join(env.assetsDir, 'wave_all.png'))) return;
  fs.mkdirSync(env.iconsDir, { recursive: true });
  // Один поток — один ffmpeg. Между запусками event loop свободен и
  // сервер успевает отправлять heartbeat-тост.
  for (let i = 0; i < data.streams.length; i++) {
    await buildOne(i, data.streams[i], WAVE_GENRES, env);
  }
  try {
    fs.readdirSync(env.iconsDir).forEach(function (f) {
      const m = f.match(/^wave_(\d+)\.(png|json)$/);
      if (m && parseInt(m[1], 10) >= data.streams.length) {
        fs.unlinkSync(path.join(env.iconsDir, f));
      }
    });
  } catch (e) { /* best-effort */ }
}

// Запросы на пересборку идут строго по очереди: два быстрых «Сохранить»
// не должны одновременно писать один и тот же wave_N.png. Возвращаем Promise.
let buildQueue = Promise.resolve();
function buildAll(data, WAVE_GENRES, options) {
  const snapshot = data && Array.isArray(data.streams)
    ? JSON.parse(JSON.stringify({ streams: data.streams }))
    : null;
  const task = buildQueue.then(function () {
    return buildAllNow(snapshot, WAVE_GENRES, options);
  });
  // Ошибка одного запроса не должна навсегда останавливать очередь.
  buildQueue = task.then(function () {}, function () {});
  return task;
}

module.exports = { buildAll: buildAll, labelFor: labelFor };
