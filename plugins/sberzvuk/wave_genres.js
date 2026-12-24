'use strict';

// v0.1.51: точные жанры из каталога Звука (WaveSettings.pm / strings.txt).
// Широкие переключатели WAVE_GENRES в index.js оставлены для совместимости.
// name + type передаются в personalWaveContent.options.genre как есть.
var FAMILIES = [
  {
    id: "rock",
    label: "Рок и метал",
    genres: [
      { name: "alternative_metal", label: "Альтернативный метал", type: "LVL3" },
      { name: "anatolian_rock", label: "Анатолийский рок", type: "LVL3" },
      { name: "art_rock", label: "Арт-рок", type: "LVL3" },
      { name: "christian_rock", label: "Христианский рок", type: "LVL3" },
      { name: "classic_rock", label: "Классический рок", type: "LVL3" },
      { name: "death_metal", label: "Дэт-метал", type: "LVL3" },
      { name: "deathcore", label: "Дэскор", type: "LVL3" },
      { name: "djent", label: "Джент", type: "LVL3" },
      { name: "doom_metal", label: "Дум-метал", type: "LVL3" },
      { name: "folk_metal", label: "Фолк-метал", type: "LVL3" },
      { name: "folk_rock", label: "Фолк-рок", type: "LVL3" },
      { name: "funk_rock", label: "Фанк-рок", type: "LVL3" },
      { name: "garage_rock", label: "Гаражный рок", type: "LVL3" },
      { name: "glam_metal", label: "Глэм-метал", type: "LVL3" },
      { name: "gothic_metal", label: "Готик-метал", type: "LVL3" },
      { name: "gothic_rock", label: "Готик-рок", type: "LVL3" },
      { name: "grunge", label: "Гранж", type: "LVL3" },
      { name: "hard_rock", label: "Хард-рок", type: "LVL3" },
      { name: "hardcore_punk", label: "Хардкор-панк", type: "LVL3" },
      { name: "heavy_metal", label: "Хэви-метал", type: "LVL3" },
      { name: "indie_rock", label: "Инди-рок", type: "LVL3" },
      { name: "industrial_metal", label: "Индастриал-метал", type: "LVL3" },
      { name: "industrial_rock", label: "Индастриал-рок", type: "LVL3" },
      { name: "j_rock", label: "J-Rock", type: "LVL3" },
      { name: "melodic_metal", label: "Мелодик-метал", type: "LVL3" },
      { name: "metalcore", label: "Металкор", type: "LVL3" },
      { name: "pop_punk", label: "Поп-панк", type: "LVL3" },
      { name: "pop_rock", label: "Поп-рок", type: "LVL3" },
      { name: "post_grunge", label: "Пост-гранж", type: "LVL3" },
      { name: "post_hardcore", label: "Пост-хардкор", type: "LVL3" },
      { name: "post_punk", label: "Пост-панк", type: "LVL3" },
      { name: "post_rock", label: "Пост-рок", type: "LVL3" },
      { name: "power_metal", label: "Пауэр-метал", type: "LVL3" },
      { name: "prog_rock", label: "Прогрессивный рок", type: "LVL3" },
      { name: "progressive_metal", label: "Прогрессивный метал", type: "LVL3" },
      { name: "psychedelic_rock", label: "Психоделический рок", type: "LVL3" },
      { name: "punk_rock", label: "Панк-рок", type: "LVL3" },
      { name: "russian_rock", label: "Русский рок", type: "LVL3" },
      { name: "shoegaze", label: "Шугейз", type: "LVL3" },
      { name: "ska", label: "Ска", type: "LVL3" },
      { name: "ska_punk", label: "Ска-панк", type: "LVL3" },
      { name: "space_rock", label: "Спейс-рок", type: "LVL3" },
      { name: "surf_rock", label: "Сёрф-рок", type: "LVL3" },
      { name: "symphonic_metal", label: "Симфоник-метал", type: "LVL3" },
    ]
  },
  {
    id: "electronic",
    label: "Электроника",
    genres: [
      { name: "breakbeat_breaks", label: "Брейкбит", type: "LVL3" },
      { name: "breakcore", label: "Брейккор", type: "LVL3" },
      { name: "chillwave", label: "Чиллвейв", type: "LVL3" },
      { name: "darkwave", label: "Дарквейв", type: "LVL3" },
      { name: "digital_hardcore", label: "Диджитал-хардкор", type: "LVL3" },
      { name: "downtempo", label: "Даунтемпо", type: "LVL3" },
      { name: "dubstep", label: "Дабстеп", type: "LVL3" },
      { name: "ebm", label: "EBM", type: "LVL3" },
      { name: "edm", label: "EDM", type: "LVL3" },
      { name: "electro", label: "Электро", type: "LVL3" },
      { name: "french_house", label: "Французский хаус", type: "LVL3" },
      { name: "future_bass", label: "Фьючер-бэйс", type: "LVL3" },
      { name: "future_funk", label: "Фьючер-фанк", type: "LVL3" },
      { name: "glitch", label: "Глитч", type: "LVL3" },
      { name: "hardbass", label: "Хардбасс", type: "LVL3" },
      { name: "house", label: "Хаус", type: "LVL2" },
      { name: "idm", label: "IDM", type: "LVL3" },
      { name: "industrial", label: "Индастриал", type: "LVL3" },
      { name: "lo_fi_house", label: "Lo-Fi хаус", type: "LVL3" },
      { name: "neurofunk", label: "Нейрофанк", type: "LVL3" },
      { name: "progressive_house", label: "Прогрессив-хаус", type: "LVL3" },
      { name: "synthwave", label: "Синтвейв", type: "LVL3" },
      { name: "tech_house", label: "Тех-хаус", type: "LVL3" },
      { name: "trance", label: "Транс", type: "LVL3" },
      { name: "trip_hop", label: "Трип-хоп", type: "LVL3" },
      { name: "witch_house", label: "Вич-хаус", type: "LVL3" },
    ]
  },
  {
    id: "pop",
    label: "Поп и ретро",
    genres: [
      { name: "alternative_pop", label: "Альтернативный поп", type: "LVL3" },
      { name: "art_pop", label: "Арт-поп", type: "LVL3" },
      { name: "bedroom_pop", label: "Бедрум-поп", type: "LVL3" },
      { name: "c_pop", label: "C-Pop", type: "LVL3" },
      { name: "children", label: "Детские песни", type: "LVL3" },
      { name: "city_pop", label: "Сити-поп", type: "LVL3" },
      { name: "disco", label: "Диско", type: "LVL2" },
      { name: "electro_swing", label: "Электро-свинг", type: "LVL3" },
      { name: "estrada", label: "Эстрада", type: "LVL3" },
      { name: "eurodance", label: "Евродэнс", type: "LVL3" },
      { name: "italo_disco", label: "Итало-диско", type: "LVL3" },
      { name: "j_pop", label: "J-Pop", type: "LVL3" },
      { name: "new_wave", label: "Новая волна", type: "LVL3" },
      { name: "nu_disco", label: "Ну-диско", type: "LVL3" },
      { name: "synthpop", label: "Синти-поп", type: "LVL3" },
    ]
  },
  {
    id: "urban",
    label: "Хип-хоп и R&B",
    genres: [
      { name: "brazilian_phonk", label: "Бразильский фонк", type: "LVL3" },
      { name: "emo_rap", label: "Эмо-рэп", type: "LVL3" },
      { name: "funk", label: "Фанк", type: "LVL2" },
      { name: "grime", label: "Грайм", type: "LVL3" },
      { name: "instrumental_hip_hop", label: "Инструментальный хип-хоп", type: "LVL3" },
      { name: "k_rap", label: "K-Rap", type: "LVL3" },
      { name: "lo_fi_hip_hop", label: "Lo-Fi хип-хоп", type: "LVL3" },
      { name: "neo_soul", label: "Нео-соул", type: "LVL3" },
      { name: "pop_rap", label: "Поп-рэп", type: "LVL3" },
      { name: "rap_rock", label: "Рэп-рок", type: "LVL3" },
      { name: "reggaeton", label: "Реггетон", type: "LVL3" },
      { name: "rnb", label: "R&B", type: "LVL3" },
      { name: "soul", label: "Соул", type: "LVL3" },
      { name: "trap", label: "Трэп", type: "LVL3" },
      { name: "underground_hip_hop", label: "Андеграундный хип-хоп", type: "LVL3" },
    ]
  },
  {
    id: "jazz",
    label: "Джаз и блюз",
    genres: [
      { name: "jazz", label: "Джаз", type: "LVL1" },
      { name: "bebop", label: "Бибоп", type: "LVL3" },
      { name: "gospel", label: "Госпел", type: "LVL3" },
      { name: "jazz_fusion", label: "Джаз-фьюжн", type: "LVL3" },
      { name: "smooth_jazz", label: "Смус-джаз", type: "LVL3" },
      { name: "swing", label: "Свинг", type: "LVL3" },
    ]
  },
  {
    id: "world",
    label: "Фолк и мир",
    genres: [
      { name: "latin", label: "Латиноамериканская", type: "LVL1" },
      { name: "afrobeat", label: "Афробит", type: "LVL3" },
      { name: "bollywood", label: "Болливуд", type: "LVL3" },
      { name: "bossa_nova", label: "Босса-нова", type: "LVL3" },
      { name: "chanson", label: "Русский шансон", type: "LVL2" },
      { name: "christian", label: "Христианская", type: "LVL3" },
      { name: "dark_folk", label: "Дарк-фолк", type: "LVL3" },
      { name: "folk", label: "Фолк", type: "LVL2" },
      { name: "folk_pop", label: "Фолк-поп", type: "LVL3" },
      { name: "mambo", label: "Мамбо", type: "LVL3" },
      { name: "non_music", label: "Не музыка", type: "LVL3" },
      { name: "religion", label: "Религиозная", type: "LVL2" },
      { name: "romance", label: "Романсы", type: "LVL3" },
      { name: "rumba", label: "Румба", type: "LVL3" },
      { name: "russian_bard", label: "Бардовская песня", type: "LVL3" },
      { name: "salsa", label: "Сальса", type: "LVL3" },
      { name: "samba", label: "Самба", type: "LVL3" },
      { name: "singer_songwriter", label: "Авторская песня", type: "LVL2" },
      { name: "soviet_music", label: "Советская музыка", type: "LVL3" },
      { name: "world", label: "Мир", type: "LVL3" },
    ]
  },
  {
    id: "calm",
    label: "Классика и атмосфера",
    genres: [
      { name: "ambient", label: "Эмбиент", type: "LVL3" },
      { name: "easy_listening", label: "Лёгкая музыка", type: "LVL2" },
      { name: "lounge", label: "Лаунж", type: "LVL2" },
      { name: "lullaby", label: "Колыбельные", type: "LVL3" },
      { name: "neo_classical", label: "Неоклассика", type: "LVL3" },
      { name: "new_age", label: "Нью-эйдж", type: "LVL3" },
      { name: "symphony", label: "Симфоническая музыка", type: "LVL3" },
    ]
  },
];

function family(id) {
  for (var i = 0; i < FAMILIES.length; i++) { if (FAMILIES[i].id === String(id)) { return FAMILIES[i]; } }
  return null;
}

function find(familyId, name) {
  var f = family(familyId);
  if (!f || !name) { return null; }
  for (var i = 0; i < f.genres.length; i++) { if (f.genres[i].name === String(name)) { return f.genres[i]; } }
  return null;
}

function all() {
  var out = [];
  FAMILIES.forEach(function (f) { f.genres.forEach(function (g) { out.push({ name: g.name, label: g.label, type: g.type, family: f.id }); }); });
  return out;
}

function options(id) {
  var f = family(id);
  var list = [{ value: '', label: 'Не выбирать' }];
  if (!f) { return list; }
  f.genres.forEach(function (g) { list.push({ value: g.name, label: g.label }); });
  return list;
}

module.exports = { FAMILIES: FAMILIES, family: family, find: find, all: all, options: options };
