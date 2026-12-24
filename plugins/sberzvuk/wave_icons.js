'use strict';
// Генератор иконок потоков «Мой поток» в стиле «Свободный кадр · мягкий фокус».
// Языковая печать лежит в основе (четыре готовых кадра), популярность
// добавляет стеклянную капсулу со звёздами, настроение и энергия — две
// шкалы, а подпись жанров рисуется шрифтом Zvuk Headline Demo Bold.
//
// Правила подписи: пользователь выбирает максимум строк (1–4, по умолчанию
// три). Длинные названия переносятся по словам; внутри строки слова
// разделяются точкой. Если не помещается хотя бы одна буква — МИКС. Строки
// центрируются по горизонтали. Логотип станции не используется и не
// перекрашивается.

const fs = require('fs');
const path = require('path');
const cp = require('child_process');

const FFMPEG = '/usr/bin/ffmpeg';
const ASSETS_DIR = path.join(__dirname, 'assets');
const ICONS_DIR = path.join(__dirname, 'icons');
const FONT_PATH = path.join(__dirname, 'fonts', 'ZvukHeadlineDemo-Bold.ttf');

const BASES = {
  all: 'wave_all.png',
  foreign: 'wave_foreign.png',
  russian: 'wave_russian.png',
  instrumental: 'wave_instrumental.png'
};

const MOOD_LEVEL = { sad: 1, neutral: 2, fun: 3 };
const ENERGY_LEVEL = { calm: 1, neutral: 2, energy: 3 };
// Готовые непрозрачные слои 1001x1001 нарезаны из утверждённого макета.
// Одинаковые для всех языков и состояний позиции должны совпадать с
// RATING_BOX / GAUGE_BOX в .scratch/zvuk-icon-concepts/production_postcards.py.
const RATING_BOX = { x: 790, y: 64 };
const GAUGE_BOX = { x: 88, y: 572 };

const FONT_SIZE = 72;
const FIELD_W = 880;        // ширина текстового поля
const LINE_STEP = 104;      // v0.1.48: межстрочный интервал 86 → 104 px
const GENRES_CENTER_Y = 822; // общий центр сетки подписей в 1, 2 или 3 строки
const TEXT_COLOR = 'white';
const TEXT_SHADOW = { color: 'black@0.45', x: 0, y: 2 };
const DEFAULT_LABEL_LINES = 3;
const MAX_LABEL_LINES = 4;
// v0.1.50: четыре строки 72px с шагом 104px уже перекрывают шкалы и нижний
// край. Для них — чуть меньший кегль и плотнее интерлиньяж; 1–3 строки
// сохраняют утверждённую предыдущими сборками вёрстку без изменений.
const FOUR_LINE_LAYOUT = { fontSize: 66, lineStep: 76, centerY: 823 };

// Ширины букв Zvuk Headline Demo Bold 72px (единицы шрифта при 72px).
// Перенос считается без рендера и без системных шрифтов.
const GLYPH_W = {"А":42,"Б":41,"В":41,"Г":35,"Д":46,"Е":38,"Ё":38,"Ж":58,"З":37,"И":47,"Й":47,"К":43,"Л":44,"М":56,"Н":47,"О":47,"П":46,"Р":40,"С":39,"Т":37,"У":41,"Ф":55,"Х":42,"Ц":47,"Ч":42,"Ш":61,"Щ":63,"Ъ":45,"Ы":55,"Ь":40,"Э":40,"Ю":64,"Я":42,"0":37,"1":37,"2":37,"3":37,"4":37,"5":37,"6":37,"7":37,"8":37,"9":37," ":15,"·":15,",":23,"/":24,".":21,"-":29,"?":34};

function textWidth(s) {
  let w = 0;
  for (const ch of s) { w += (GLYPH_W[ch] !== undefined ? GLYPH_W[ch] : GLYPH_W['?']); }
  return w;
}

// Значение из настроек может прийти строкой или числом. Некорректное —
// прежнее поведение (три строки).
function labelLinesLimit(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_LABEL_LINES ? n : DEFAULT_LABEL_LINES;
}

// Подпись жанров: null → МИКС. Слова многословного жанра можно переносить:
// разделитель «·» остаётся только между словами одной строки, на переносе
// он не висит в конце или начале строки.
function labelFor(st, WAVE_GENRES, maxLines) {
  if (!WAVE_GENRES || !WAVE_GENRES.length) return 'МИКС';
  const lineLimit = labelLinesLimit(maxLines);
  const words = [];
  WAVE_GENRES.forEach(function (g) {
    if (!(st && st.genres && st.genres[g.name])) return;
    // Точка в подписи — отдельное слово-разделитель; между жанрами она
    // ставится всегда, а внутри названия сохраняет заданный вид.
    let sep = words.length ? ' · ' : '';
    String(g.label).trim().split(/\s+/).forEach(function (part) {
      if (part === '·') { sep = ' · '; return; }
      if (!part) return;
      words.push({ text: part.toUpperCase(), sep: sep });
      sep = ' ';
    });
  });
  if (!words.length) return 'МИКС';
  const lines = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const word = words[i].text;
    if (textWidth(word) > FIELD_W) return null; // одно слово шире поля
    const cand = cur ? cur + words[i].sep + word : word;
    if (textWidth(cand) <= FIELD_W) { cur = cand; continue; }
    lines.push(cur);
    if (lines.length >= lineLimit) return null; // не влезает в выбранный лимит
    cur = word;
  }
  if (cur) lines.push(cur);
  return lines.join('\n');
}

function languageFor(st) {
  return st && BASES[st.langvocal] ? st.langvocal : 'all';
}

function levelFor(map, value) {
  return map[value] !== undefined ? map[value] : 2;
}

// Настройка wave_popular: 'null' — две звезды (по умолчанию), '0' — очень
// популярные (три), '1' — менее популярные (одна).
function starsFor(st) {
  const v = st && st.popular !== null && st.popular !== undefined ? String(st.popular) : '';
  if (v === '0') return 3;
  if (v === '1') return 1;
  return 2;
}

function layersFor(st) {
  const lang = languageFor(st);
  const ml = levelFor(MOOD_LEVEL, st && st.mood);
  const el = levelFor(ENERGY_LEVEL, st && st.energy);
  const stars = starsFor(st);
  return {
    lang: lang,
    moodLevel: ml,
    energyLevel: el,
    stars: stars,
    base: BASES[lang],
    rating: 'wave_rating_' + lang + '_' + stars + '.png',
    gauge: 'wave_gauge_' + lang + '_' + ml + '_' + el + '.png'
  };
}

function filterPath(p) {
  // В filtergraph обратные слэши и двоеточия — служебные символы.
  return String(p).replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function quoteFilter(s) {
  return "'" + filterPath(s) + "'";
}

function layoutFor(lineCount) {
  if (lineCount === MAX_LABEL_LINES) return FOUR_LINE_LAYOUT;
  return { fontSize: FONT_SIZE, lineStep: LINE_STEP, centerY: GENRES_CENTER_Y };
}

// v0.1.42: запуск ffmpeg только асинхронно. Раньше spawnSync блокировал
// event loop на всё время перекодирования, и таймеры тостов в Radio for Me /
// ZVUK не могли продлить сообщение. Слои подаются отдельными входами — это
// одна сборка и один таймаут, как и прежде.
function ffmpegRun(spec) {
  return new Promise(function (resolve) {
    let done = false;
    function finish(ok) {
      if (done) return;
      done = true;
      resolve(ok);
    }
    let child;
    try {
      const args = ['-y', '-loglevel', 'error'];
      spec.inputs.forEach(function (file) { args.push('-i', file); });
      args.push('-filter_complex', spec.graph, '-map', '[out]', '-frames:v', '1', spec.out);
      child = cp.spawn(FFMPEG, args, { stdio: ['ignore', 'ignore', 'ignore'] });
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

// Спецификация сборки: подложка → звёзды → шкалы → строки жанров.
// Отсутствующий слой пропускается (проще диагностировать неполную установку).
function compositionFor(layers, label, env, withText) {
  const inputs = [path.join(env.assetsDir, layers.base)];
  const chain = [];
  let current = '0:v';

  function overlay(name, box) {
    const file = path.join(env.assetsDir, name);
    if (!fs.existsSync(file)) return false;
    const n = inputs.length;
    inputs.push(file);
    chain.push('[' + current + '][' + n + ':v]overlay=x=' + box.x + ':y=' + box.y + ':format=auto[ov' + n + ']');
    current = 'ov' + n;
    return true;
  }

  overlay(layers.rating, RATING_BOX);
  overlay(layers.gauge, GAUGE_BOX);

  const textFiles = [];
  if (withText && fs.existsSync(env.fontPath)) {
    const lines = label.split('\n');
    // Строки центрируются вокруг общего центра блока. Шаг 72px сливал
    // прописные буквы на уменьшенной карточке, 86px давал лишь небольшой
    // просвет. Шаг 104px оставляет между строками около 35px в исходнике
    // (примерно 10px на карточке шириной 300px). Шкалы подняты до y=572,
    // чтобы три строки помещались между ними и нижним краем. Каждая строка —
    // отдельный drawtext.
    const layout = layoutFor(lines.length);
    const firstLineY = layout.centerY - (lines.length - 1) * layout.lineStep / 2;
    for (let li = 0; li < lines.length; li++) {
      const tf = path.join(env.iconsDir, '.wave_label_' + env.idx + '_' + li + '.txt');
      fs.writeFileSync(tf, lines[li]);
      textFiles.push(tf);
      chain.push('[' + current + ']drawtext=fontfile=' + quoteFilter(env.fontPath) +
        ':textfile=' + quoteFilter(tf) +
        ':fontsize=' + layout.fontSize + ':fontcolor=' + TEXT_COLOR +
        ':shadowcolor=' + TEXT_SHADOW.color + ':shadowx=' + TEXT_SHADOW.x + ':shadowy=' + TEXT_SHADOW.y +
        ':x=(w-text_w)/2:y=' + (firstLineY + li * layout.lineStep) + '[dt' + li + ']');
      current = 'dt' + li;
    }
  }

  if (!chain.length) chain.push('[0:v]null[out]');
  else chain.push('[' + current + ']null[out]');
  return { spec: { inputs: inputs, graph: chain.join(';'), out: path.join(env.iconsDir, 'wave_' + env.idx + '.png') }, textFiles: textFiles };
}

async function buildOne(idx, st, WAVE_GENRES, env) {
  const layers = layersFor(st);
  const src = path.join(env.assetsDir, layers.base);
  if (!fs.existsSync(src)) return;
  const out = path.join(env.iconsDir, 'wave_' + idx + '.png');
  const hashFile = path.join(env.iconsDir, 'wave_' + idx + '.json');
  const maxLines = labelLinesLimit(env.maxLines);
  const label = labelFor(st, WAVE_GENRES, maxLines) || 'МИКС';
  const params = JSON.stringify({
    v: 9, l: layers.lang, m: st && st.mood, e: st && st.energy, p: layers.stars, t: label, n: maxLines
  });
  try {
    if (fs.existsSync(out) && fs.existsSync(hashFile) && fs.readFileSync(hashFile, 'utf8') === params) return;
  } catch (e) { /* best-effort */ }

  const hasFont = fs.existsSync(env.fontPath);
  const renderEnv = Object.assign({}, env, { idx: idx });
  let textFiles = [];
  try {
    let fullOk = false;
    if (hasFont) {
      const full = compositionFor(layers, label, renderEnv, true);
      textFiles = full.textFiles;
      fullOk = await env.run(full.spec);
    }
    if (!fullOk) {
      // drawtext может отсутствовать в сборке ffmpeg — собираем карточку
      // с настоящими шкалами и звёздами, но без подписи.
      const plain = compositionFor(layers, label, renderEnv, false);
      const plainOk = await env.run(plain.spec);
      if (!plainOk) {
        // совсем без рендера — остаётся целая базовая карточка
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
    textFiles.forEach(function (tf) { try { if (fs.existsSync(tf)) fs.unlinkSync(tf); } catch (e) { /* best-effort */ } });
  }
}

async function buildAllNow(data, WAVE_GENRES, options) {
  if (!data || !Array.isArray(data.streams) || !data.streams.length) return;
  const opts = options || {};
  const env = {
    assetsDir: opts.assetsDir || ASSETS_DIR,
    iconsDir: opts.iconsDir || ICONS_DIR,
    fontPath: opts.fontPath || FONT_PATH,
    maxLines: labelLinesLimit(opts.maxLines),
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

module.exports = {
  buildAll: buildAll,
  labelFor: labelFor,
  starsFor: starsFor,
  layersFor: layersFor,
  compositionFor: compositionFor,
  labelLinesLimit: labelLinesLimit,
  layoutFor: layoutFor
};
