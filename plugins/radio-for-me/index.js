'use strict';

// radio-for-me v1.4: объединённый плагин «Радио для меня»
// Состав: radio-importer v3.8 (импорт, проверка живости, изолятор, экспорт,
// восстановление) + радио-библиотека (дерево категорий «Мои радио»,
// логотипы, картинки категорий, настройки категорий).
// Все данные — в папке плагина: stations.json, stations-data.json, images/
// Сортировка категорий — по алфавиту, ИЗОЛЯТОР всегда в конце списка
// (перед служебными «Без категории» и «Все станции»).
// Проверка версии: grep -c "radio-for-me v1.4" index.js должно давать 2
// v1.6.3: удаление отмеченных станций (псевдопункт в «Назначении категорий»),
// сортировка списков, переименования секций экспорта/восстановления (в рантайме)
// v1.6.4: секция «Удаление отмеченных» убрана, вместо неё — выключатель
// «Подтверждаю удаление» в «Назначении категорий» (двухшаговое подтверждение)
// v1.6.5: исправлен поиск помеченных станций — ключи меток приведены к виду
// «cat_<hash>» (encodeId); старые метки мигрируют при первом сохранении
// v1.7.0: три секции категорий объединены в одну «Категории» (селект + имя +
// выключатель подтверждения), секция «Удаление станций» убрана (удалять станции
// можно через пометку в «Назначении категорий»), «О плагине» — в конце списка,
// версия и дата релиза — константами PLUGIN_VERSION / PLUGIN_RELEASE_DATE
// v1.7.1: секция «Назначение категорий» переименована в
// «Назначение Категорий и удаление станций» (описание дополнено про удаление)
// v1.7.2: секция «Автопроверка станций» — штрафы станциям, которые не заиграли
// (с проверкой интернета), проверка в простое после загрузки, автоочистка
// сирот в том же прогоне; наблюдение за плеером через socket.io pushState
// v1.7.3: штрафы только при повторной неудаче той же станции в пределах
// «Окна повтора»; листание списков больше не создаёт неудач — любое начало
// v1.7.4: триггер «после остановки» — прогон через окно тишины после
// настоящего останова воспроизведения (не паузы); версия в package.json
// v1.7.5: пиктограммы статических секций (импорт, проверка, экспорт,
// восстановление); описание восстановления дополнено про свои логотипы
// воспроизведения снимает висящую попытку
// v1.7.6: восстановление — png из корня флешки копируются в images/ (существующие
// имена не перезаписываются), «свой» ZIP узнаётся по манифесту — имя архива любое
// v1.7.7: переключатель источника восстановления (флешка / Volumio / везде),
// читатель ZIP понимает deflate, при неудаче тост перечисляет проверенные файлы
// v1.7.8: экспорт сразу копирует свежий архив на все подключённые флешки —
// скачивание по ссылке больше не нужно
// v1.7.9: носители — по /proc/mounts (настоящие USB), отчёт операций —
// в restore-report.txt, перезапуск Volumio — из настроек
// v1.7.10: копирование на носители — через чтение/запись содержимого:
// copyFileSync на FAT/exFAT падает с EPERM при попытке сохранить
// права доступа и время модификации, которые там не поддерживаются
// v1.7.11: секции «Восстановить из архива» и «Источник восстановления»
// объединены; источники архива — выпадающий список с датами, кнопка «Поиск»
// пересканирует; описания — без упоминаний переупаковки и ручного скачивания
// v1.7.12: «Восстановить» — секционная кнопка внизу секции; её нажатие
// передаёт выбранное значение списка источников (кнопки внутри содержимого
// значений не передают — потому и выходил тост «выберите источник»
// v2.0: полный перевод интерфейса; словарь — в lang-en.js;
// по умолчанию English, явный выбор — в секции «Язык интерфейса»)
// v2.0.5: снимок нативного списка «Мои веб-радио» (native-my-web-radio.json) живёт
// в папке плагина и обновляется после каждого изменения списка; самозасев
// на чистой системе — сначала из снимка, затем посев из библиотеки stations.json
// v2.0.6: секция «Обновления» — проверка версии и установка обновления с GitHub;
// обновляются только файлы кода (index.js, lang-en.js, package.json, README.md,
// .gitignore), данные плагина физически не участвуют в операции
// v2.0.7: тост проверки обновлений показывает обе версии (локальную и GitHub);
// перед обновлением файлы кода сохраняются в .bak-копии (откат — командой cp)
// v2.0.8: починена сломанная запись словаря — описание секции «Обновления»
// v2.0.9: экспорт JSON и M3U берёт категорию станции той же цепочкой, что и
// интерфейс: categoryOf (ИЗОЛЯТОР, ручные назначения config.json, карта и записи
// библиотеки stations.json), запасной источник — stations-data.json
// v2.0.11: тап-переключение через перехват commandRouter.play: повторный тап
// по играющей станции — следующий поток цепочки по кругу; тап по неиграющей —
// последний выбранный поток (сессионная память). Сравнение версий в модуле
// обновлений понимает любое число сегментов (было — только первые три)
// v2.0.12: тап не срабатывал — вызов воспроизведения из решётки идёт через
// commandRouter.playerPlay, а не commandRouter.play (журнал: обёртка не видела
// вызовов). Перехват установлен на оба метода; фильтр по service снят (тап
// приходит со service mywebradio); вход перехвата и тихие ветки логируются в debug
// (с 2.0.53: play-вход / tap-пропуск — уровень debug); первая подача при переключении — тоже playerPlay
// v2.0.13: путь тапа найден по журналам Volumio: воспроизведение из решётки
// идёт через volumioReplaceandPlayItems (play/playerPlay тапом не вызываются).
// Логика тапа добавлена в обёртку volumioReplaceandPlayItems: адрес подменяется
// мутированием запроса — переключение делает само ядро (ClearQueue → play)
// v2.0.14: перехват volumioReplaceandPlayItems не вставал — в момент загрузки
// плагина метода на commandRouter ещё нет (ядро определяет его позже). Установка
// отложенная: попытка каждые 500 мс до появления метода
// v2.0.15: метод не находится на экземпляре commandRouter даже когда ядро
// его вызывает. Обёртка ставится и на экземпляр, и на прототип класса (класс
// ищется в require.cache), имена кандидатов — по подстрокам play/replace без
// учёта регистра; diag печатает конструктор объекта и найденные методы
// v2.0.16: вход перехвата логируется безусловно (с 2.0.53 — debug; строка play-вход раньше
// стояла ПОСЛЕ фильтра http — тихий пропуск выглядел как отсутствие вызова).
// Добавлена сеть на методы очереди (addQueueItems / pushQueueItems /
// clearAddPlayItems): ядро зовёт их внутри replaceAndPlay по живой ссылке
// this.*, и они всегда проходят через обёртку, даже если сам replaceAndPlay
// вызван по заранее захваченной (bound) ссылке мимо прототипа
// v2.0.17: перехват работает — обёртка очереди видит каждый тап (4 пары
// play-вход на 4 тапа), но в логе uri пустой: первым по цепочке идёт
// clearAddPlayItems («Preload queue cleared») с пустым объектом — он съедал
// 250-мс дебаунс, и настоящий addQueueItems молча пропускался. Теперь тап-
// логика живёт ТОЛЬКО на addQueueItems (там уже готовый uri из решётки),
// остальные методы очереди — диагностический лог без дебаунса; в лог добавлены
// имя метода и предпросмотр аргумента при пустом uri
// v2.0.18: адресат реальных добавлений найден — CoreStateMachine (живой
// журнал тапа: CoreStateMachine::addQueueItems, следом «Adding Item to
// queue: http://…»). Обёртка на commandRouter.addQueueItems тапов не видит —
// ядро зовёт stateMachine напрямую. Обёртка ставится прямо на экземпляр
// stateMachine: addQueueItems — тап-логика, clearAddPlayItems — наблюдение;
// если stateMachine в момент загрузки ещё не создан — попытки каждые 500 мс
// v2.0.19: цикл тапа замирал на резерве — после переключения следующий
// тап повторял последний выбор вместо следующего потока. Причина: sameStation
// сравнивал записи по ссылке, а findRecordByUri каждый раз парсит файл и
// возвращает НОВЫЙ объект — сравнение ссылок всегда ложно (на основном
// потоке спасало прямое сравнение адресов, на резерве его нет). Теперь
// записи сравниваются по первичному адресу; в ветке «не та станция» —
// диагностика: статус и uri играющего
// v2.0.20: цикл тапа шагал через один — каждое переключение ставило замок
// _tapBusy на 5 секунд, а тап внутри замка глотался молча (наследие времён,
// когда логика жила на нескольких обёртках; теперь она в одном месте).
// Замок сокращён до 400 мс — глотает только дубли одного тапа; пропуск
// замка логируется
// v2.0.21: мёртвый поток клинил процесс — красный тост ядра и тишина.
// Сторож markPlayAttempt: если за 10 секунд после добавления в очередь
// станция не заиграла (чужая игра попытку не снимает), поток считается
// мёртвым — авто-переход на следующий поток цепочки, как у тапа. Погибшие
// адреса держатся в сессионном наборе и повторно не пробуются; мертва вся
// цепочка — учёт неудачи штатным механизмом (окно повтора, штраф, ИЗОЛЯТОР).
// Во время прогона автопроверки сторож не работает — у прогона своя проверка
// v2.0.33: автоматика вычищена. Сторож — детектор: не заиграл за 10 секунд —
// адрес в сессионный набор погибших и тост («Поток не отвечает: имя (N/M)» с
// резервами, «Резервов нет: имя» — однопоточная станция). Переходов, проб и
// штрафов нет — выбор станции за тапом: тап обходит погибшие адреса сессии
// (в обеих ветках), живых нет — «Резервы закончились» и играем как есть.
// Автопроверка v1.7.x удалена целиком (штрафы, прогоны в простое и после
// останова, авто-ИЗОЛЯТОР, проба интернета); в настройках — «Обслуживание
// списков» с одной автоочисткой сирот. Тап-тосты обёрнуты в tStr
// v2.0.38: вся автоматика после 2.0.19 снята: сторож-детектор, похороны,
// обходы погибших, словарные записи сторожа. Тап всегда играет «следующий
// поток цепочки по кругу» (играющая станция) или «последний выбор»
// (неиграющая) — любой адрес пробуется как есть; мёртвый поток даёт ошибку
// ядра, следующий тап уводит дальше. Замок 400 мс и сравнение по первичному
// адресу — наследие 2.0.19/2.0.20, сохранены
// v2.0.39: тап по играющей однопоточной станции даёт тост «Резервов нет:
// имя» (по-английски — No backups); автоочистка осиротевших привязок
// выполняется кнопкой «Проверить загруженные станции» с отчётом в сводке,
// секция «Обслуживание списков» удалена
// v2.0.40: карантин потоков. Проверка кнопкой пробует ВСЕ адреса каждой
// станции; молчавшие во всех проходах получают пометку deadStreams в записи
// станции (stations-data.json), ответившие — оживляются автоматически.
// Станция уходит в ИЗОЛЯТОР только если молчат все её потоки. Тап тихо
// обходит карантинные потоки (в карантине вся цепочка — играет как есть).
// В настройках — секция «ИЗОЛЯТОР потоков»: обзор, оживление, проба,
// замена адреса, добавление резерва, удаление карантинного потока;
// первичный адрес защищён — не заменяется и не удаляется
// v2.0.41: секция «ИЗОЛЯТОР потоков» и обработчик действий quarantineAction
// добавлены к карантину потоков v2.0.40
// v2.0.43: «Сделать первичным» в ИЗОЛЯТОРЕ — резерв становится первичным адресом,
// привязки категории и логотипа переносятся (см. комментарий у PLUGIN_VERSION)
// v2.0.44: «Удалить поток» по первичному адресу осиротевшей станции (нет в
// «Мои веб-радио») удаляет запись целиком; живые станции под защитой
// v2.0.45: streamKey — http/https одного адреса считаются одним потоком:
// импорт, слияние, удаление дубликатов, ИЗОЛЯТОР
// v2.0.46: при удалении дубликатов остаётся первая (старая) запись —
// с привязками категории и логотипа; уникальные резервные потоки поздних
// дублей переносятся в выжившую (импорт и «Удаление дубликатов»)
// v2.0.47: фикс v2.0.46 — выжившие записи не регистрировались в наборе
// сохраняемых, «Удаление дубликатов» вычищало весь список; добавлен
// противоаварийный стоп: из непустого списка не выжил ни один кандидат —
// операция прерывается, файл не изменяется

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const libQ = require('/volumio/node_modules/kew');
const zlib = require('zlib');
const PluginUpdater = require('./plugin-update');
const ToastProgress = require('./toast-progress');

const ROOT = 'my-stations';
const STATIONS_FILE = path.join(__dirname, 'stations.json');
const IMAGES_DIR = path.join(__dirname, 'images');
const LOGO_EXTS = ['png', 'ico', 'svg', 'jpg', 'gif'];

// v1.7.0: версия и дата релиза — показываются в секции «О плагине»
const PLUGIN_VERSION = 'v2.0.71'; // v2.0.71: общий plugin-update сам проверяет новую версию
const PLUGIN_RELEASE_DATE = '2026-12-20';
// ---------- i18n (v2.0): русский и английский ----------
// Словарь — в lang-en.js; переводятся только точные совпадения строк,
// имена станций и категории пользователя не затрагиваются.
// Правило языка: нет выбора — English; выбрал в настройках — тот и работает.
let CURRENT_LANG = 'en';
// v2.0.63: путь активного config.json, чтобы зеркало копировало именно его,
// а не шаблон config.json из папки плагина.
let ACTIVE_CONFIG_FILE = '';
let R_EN = {};
try { R_EN = require('./lang-en'); } catch (e) { R_EN = {}; }
const R_EN_PREFIX = [['Ошибка: ', 'Error: '], ['Файл не читается: ', 'Cannot read the file: '], ['Язык сохранён: ', 'Language saved: '], ['Категории сохранены. К удалению помечено: ', 'Categories saved. Marked for deletion: '], ['О плагине — ', 'About the plugin — '],
	['Переключено на резерв: ', 'Switched to backup: '],
	['Возврат на основной поток: ', 'Back to primary stream: '],
	['Резервов нет: ', 'No backups: '],
	['Очищено привязок: ', 'Bindings cleaned: '],
	['Настройки сохранены. Откройте настройки заново (F5)', 'Settings saved. Reopen the settings page (F5)'],
	['Ошибка сохранения настроек', 'Failed to save settings'],
	// v2.0.40: карантин потоков (длинные строки — раньше коротких префиксов)
	['Обзор карантинных потоков — только чтение, строки обновляются при открытии настроек. «Поток»: выбор потока любой станции (карантинные помечены датой). «Адрес»: пусто — операция по выбранному потоку; вписанный адрес используется в «Заменить адрес» и «Добавить резерв». «Действие»: Оживить — снять карантин; Проверить поток — проба выбранного потока; Заменить адрес — у выбранного резерва; Добавить резерв — к станции выбранного потока (с пробой); Удалить поток — только карантинный. Сделать первичным — выбранный резерв становится первичным адресом станции: бывший первичный остаётся резервом (карантинные пометки сохраняются), привязки категории и логотипа переносятся на новый адрес. Первичный адрес напрямую не заменяется и не удаляется — сменить его можно только этим действием. Удалить поток по первичному адресу осиротевшей станции (её нет в «Мои веб-радио») удаляет запись станции целиком. Адрес, отличающийся от существующего потока только схемой (http/https), считается дубликатом — «Заменить адрес» и «Добавить резерв» его отклоняют. После операции откройте настройки заново (F5).', 'Quarantined streams review — read-only; lines refresh when the settings page is reopened. "Stream": pick a stream of any station (quarantined ones show their date). "Address": empty — operate on the selected stream; an entered address is used by "Replace address" and "Add backup". "Action": Revive — clear quarantine; Check stream — probe the selected stream; Replace address — for the selected backup; Add backup — to the station of the selected stream (with a probe); Delete stream — quarantined only. Make primary — the selected backup becomes the primary address of the station: the former primary is kept as a backup (quarantine marks are preserved) and category and logo bindings move to the new address. The primary address is not replaced or deleted directly — only the "Make primary" action can change it. Delete stream on the primary address of an orphaned station (absent from My Web Radio) deletes its record entirely. An address differing from an existing stream only by scheme (http/https) is treated as a duplicate — "Replace address" and "Add backup" reject it. Reopen the settings page (F5) after any operation.'],
	['ИЗОЛЯТОР потоков', 'Stream QUARANTINE'],
	['Потоков в карантин: ', 'Streams quarantined: '],
	['Ожило потоков: ', 'Streams revived: '],
	['Поток не отвечает: ', 'Stream does not respond: '],
	['Поток отвечает: ', 'Stream responds: '],
	['Поток оживлён: ', 'Stream revived: '],
	['Проверить поток', 'Check stream'],
	['Проверка потока', 'Stream check'],
	['Заменить адрес', 'Replace address'],
	['Добавить резерв', 'Add backup'],
	['Удалить поток', 'Delete stream'],
	['Оживить', 'Revive'],
	['Действие', 'Action'],
	['Поток (станция — адрес)', 'Stream (station — address)'],
	['Основной поток', 'Primary stream'],
	['Резерв ', 'Backup '],
	[' — в карантине с ', ' — quarantined since '],
	['Адрес не изменён — совпадает с текущим', 'Address unchanged — same as the current one'],
	['Дубликат существующего потока (http/https) — операция отменена', 'Duplicate of an existing stream (http/https) — operation cancelled'],
	['Адрес заменён: ', 'Address replaced: '],
	['Адрес', 'Address'],
	['Выберите действие', 'Select an action'],
	['Выберите поток', 'Select a stream'],
	['Впишите адрес', 'Enter an address'],
	['Первичный адрес защищён — операция отменена', 'The primary address is protected — operation cancelled'],
	['Удаление потока: выберите карантинный поток', 'Delete stream: pick a quarantined stream'],
	['Замена адреса: выберите резерв', 'Replace address: pick a backup'],
	['Замена адреса: впишите новый адрес', 'Replace address: enter the new address'],
	['Добавление резерва: впишите адрес', 'Add backup: enter the address'],
	['Резерв добавлен: ', 'Backup added: '],
	['Поток удалён: ', 'Stream deleted: '],
	['Проверка не удалась: ', 'Check failed: '],
	['Карантин пуст — потоков нет', 'Quarantine is empty — no streams'],
['Карантин потоков очищен. Откройте настройки заново (F5)', 'Stream quarantine cleared. Reopen the settings page (F5)'],
	// v2.0.43: «Сделать первичным» — резерв становится первичным адресом станции
	['Сделать первичным', 'Make primary'],
	['Выбранный поток уже первичный', 'The selected stream is already the primary one'],
	['Первичный адрес сменён на: ', 'Primary address changed to: '],
	['. Бывший первичный остался резервом', '. The former primary is kept as a backup'],
	// v2.0.44: удаление осиротевшей станции целиком
	['Станция удалена целиком: ', 'Station fully deleted: '],
	// v2.0.46: перенос резервов при удалении дублей
	['. Резервов перенесено: ', '. Backups transferred: ']];
const SUM_RULES = [
	['простое после загрузки', 'idle after boot'],
	['тишина после останова', 'silence after stop'],
	['. В ИЗОЛЯТОР переведено: ', '. Moved to QUARANTINE: '],
	['Резервов задействовано: ', 'Backups used: '],
	['Загружено станций: ', 'Stations loaded: '],
	['Дубликатов в списке пропущено: ', 'Duplicates skipped in the list: '],
	['Добавлено станций: ', 'Stations added: '],
	['. Всего в списке: ', '. Total in the list: '],
	['Импорт отменён: ни одна станция не отвечает — похоже, проблема с интернетом (', 'Import cancelled: no station responds — it looks like an internet problem ('],
	['ИЗОЛЯТОР', 'QUARANTINE'],
	[' из ', ' of ']];
// v2.0.3: старые русские сводки (до v2.0.3) переводятся на показе;
// правило применяется, только если строка начинается как сводка операции
const SUM_HEADS = /^(Резервов задействовано|Проверка прервана|Импорт отменён)/;
function tStr(s) {
	const k = String(s == null ? '' : s);
	if (CURRENT_LANG !== 'en') return k;
	if (R_EN[k] !== undefined) return R_EN[k];
	for (let i = 0; i < R_EN_PREFIX.length; i++) {
		if (k.indexOf(R_EN_PREFIX[i][0]) === 0) return R_EN_PREFIX[i][1] + k.slice(R_EN_PREFIX[i][0].length);
	}
	if (CURRENT_LANG === 'en' && SUM_HEADS.test(k)) {
		let s2 = k;
		for (let i = 0; i < SUM_RULES.length; i++) s2 = s2.split(SUM_RULES[i][0]).join(SUM_RULES[i][1]);
		if (s2 !== k) return s2;
	}
	// v2.0.4: в журнал не попадают имена станций и категорий (из stations.json
	// и нативного списка «Мои веб-радио») — только настоящие непереведённые строки
	if (k && !tStr._miss[k] && /[\u0400-\u04FF]/.test(k)) {
		tStr.refreshKnownNames();
		if (tStr._knownOk !== false && !tStr._knownNames.has(k) && !tStr._learnedNames.has(k)) {
			tStr._miss[k] = 1;
			try { fs.appendFileSync(path.join(__dirname, 'untranslated.txt'), k + '\n'); } catch (e) {}
		}
	}
	return k;
}
tStr._miss = {};
// v2.0.4: известные имена (станции и категории) — фильтр журнала untranslated.txt.
// Два набора: _knownNames — из stations.json (обновляется по времени файла),
// _learnedNames — выученные из нативного списка «Мои веб-радио» (живут постоянно,
// перечитывание stations.json их не затирает).
tStr._knownNames = new Set();
tStr._learnedNames = new Set();
tStr._knownOk = null;
tStr._knownMtime = 0;
tStr.refreshKnownNames = function () {
	try {
		const st = fs.statSync(STATIONS_FILE);
		if (st.mtimeMs === tStr._knownMtime) return;
		const data = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8') || '{}');
		const names = new Set();
		(data.categories || []).forEach(function (c) { if (c && c.label) names.add(String(c.label)); if (c && c.name) names.add(String(c.name)); });
		(data.stations || []).forEach(function (s) { if (s && s.name) names.add(String(s.name)); });
		['ИЗОЛЯТОР', 'Без категории', 'Все станции'].forEach(function (n) { names.add(n); });
		tStr._knownNames = names;
		tStr._knownMtime = st.mtimeMs;
		tStr._knownOk = true;
	} catch (e) {
		tStr._knownOk = false;
	}
};
tStr.learnKnownNames = function (items) {
	try {
		(Array.isArray(items) ? items : []).forEach(function (s) {
			if (s && s.name) tStr._learnedNames.add(String(s.name));
		});
	} catch (e) {}
};
RadioForMe.prototype.applyLanguage = function () {
	// v2.0: автоматики нет — по умолчанию English, явный выбор из настроек
	CURRENT_LANG = (this.config && String(this.config.ui_lang || '').toLowerCase() === 'ru') ? 'ru' : 'en';
	// v2.0.3: журнал lang-debug.txt больше не ведётся
};
function trUiconf(uiconf) {
	if (!uiconf || CURRENT_LANG !== 'en') return uiconf;
	const trItem = function (f) {
		if (!f || typeof f !== 'object') return;
		if (f.label) f.label = tStr(f.label);
		if (f.description) f.description = tStr(f.description);
		if (f.doc) f.doc = tStr(f.doc);
		if (f.saveButton && f.saveButton.label) f.saveButton.label = tStr(f.saveButton.label);
		if (Array.isArray(f.options)) f.options.forEach(function (o) { if (o && o.label) o.label = tStr(o.label); });
		if (f.value && f.value.label) f.value.label = tStr(f.value.label);
		if (Array.isArray(f.content)) f.content.forEach(trItem);
	};
	if (uiconf.name) uiconf.name = tStr(uiconf.name);
	if (uiconf.page && uiconf.page.label) uiconf.page.label = tStr(uiconf.page.label);
	if (uiconf.description) uiconf.description = tStr(uiconf.description);
	if (Array.isArray(uiconf.sections)) uiconf.sections.forEach(trItem);
	return uiconf;
}


module.exports = RadioForMe;

function RadioForMe(context) {
	this.context = context;
	this.commandRouter = context.coreCommand;
	this.logger = context.logger;
	this.config = {};
	this._updater = PluginUpdater.createUpdater({
		repo: 'RAV62/volumio',
		repoPath: 'plugins/radio-for-me',
		branch: 'main',
		root: __dirname,
		logger: this.logger,
		userAgent: 'VolumioRadio/2.0',
		skipFiles: [
			'config.json',
			'stations.json',
			'stations-data.json',
			'native-my-web-radio.json',
			'spb.json',
			'export-my-radio.json',
			'archive-manifest.json',
			'.gitignore',
			'.gitattributes'
		],
		skipPrefixes: ['images/'],
		runInstall: false,
		restart: true,
		restartDelay: 5000
	});
	try {
		fs.mkdirSync(IMAGES_DIR, { recursive: true });
	} catch (e) {}
}

RadioForMe.prototype.onVolumioStart = function () {
	try {
		const f = this.activeConfigPath();
		this.config = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
	} catch (e) {
		this.config = {};
	}
	// v2.0: применяем язык до первых тостов
	this.applyLanguage();
	return libQ.resolve();
};

RadioForMe.prototype.onStart = function () {
	this.commandRouter.volumioAddToBrowseSources(this.defineBrowseSources());
	// v2.0.33: наблюдение за плеером — детектор мёртвого потока
	this.initPlayWatch();
	// v2.0.11: перехват воспроизведения — распознавание тапа по станции
	this.installPlayInterceptor();
	// v2.0.54: проверка патча интерфейса плейлистов (автовосстановление)
	this.checkPatchOnStart();
	try { this.activeConfigPath(); } catch (e) {}
	mirrorRestoreMissing();
	try { this._updater.startAutoCheck(); } catch (e) {}
	return this.migrateSeed();
};

RadioForMe.prototype.onStop = function () {
	try {
		this.commandRouter.volumioRemoveToBrowseSources(ROOT);
	} catch (e) {}
	try { this._updater.stopAutoCheck(); } catch (e) {}
// v2.0.38: отключаем слежение за плеером
	if (this._sock) {
		try { this._sock.off('pushState', this._stateHandler); this._sock.close(); } catch (e) {}
		this._sock = null;
	}
	return libQ.resolve();
};

RadioForMe.prototype.getConfigurationFiles = function () {
	return ['config.json', 'UIConfig.json'];
};

// Свежий конфиг с диска: после «Сохранить» файл перезаписывается
RadioForMe.prototype.readConfig = function () {
	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		return JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
	} catch (e) {
		return {};
	}
};

// v2.0.48: путь АКТИВНОГО конфига Volumio (не шаблона в папке плагина)
RadioForMe.prototype.activeConfigPath = function () {
	let f = path.join(__dirname, 'config.json');
	try {
		f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
	} catch (e) {}
	ACTIVE_CONFIG_FILE = f;
	return f;
};

// v2.0.61: точечное обновление активного config.json. Раньше импорт/экспорт
// писали сюда весь self.config, загруженный на старте, и затирали категории,
// язык и прочие настройки, изменённые после запуска плагина.
RadioForMe.prototype.mergeConfigValues = function (values) {
	try {
		const f = this.activeConfigPath();
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
		if (values && typeof values === 'object') {
			Object.keys(values).forEach(function (k) { cfg[k] = values[k]; });
		}
		mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
		this.config = cfg;
		return true;
	} catch (e) {
		try { this.logger.error('[radio-for-me] mergeConfigValues: ' + e.message); } catch (e2) {}
		return false;
	}
};

// Ключ для запоминания категории, из которой станцию вручную перевели
// в ИЗОЛЯТОР. Проверка/воспроизведение вернут станцию обратно.
RadioForMe.prototype.prevCategoryKey = function (uri) {
	return 'prevcat_' + crypto.createHash('md5').update(String(uri)).digest('hex');
};

// Снять config-категорию quarantine у ожившей станции. prevcat_* хранит
// прежнюю категорию (ID), выставленную до ручного перевода в ИЗОЛЯТОР.
RadioForMe.prototype.reviveConfigCategories = function (uris) {
	try {
		const f = this.activeConfigPath();
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) { return 0; }
		const data = this.loadData();
		const cats = Array.isArray(data.categories) ? data.categories : [];
		const catIdOf = function (v) {
			const s = String(v || '').trim();
			if (!s) return '';
			for (const c of cats) {
				if (!c) continue;
				if (String(c.id) === s) return s;
				if (String(c.label) === s) return String(c.id);
			}
			return '';
		};
		let changed = 0;
		const seen = {};
		(Array.isArray(uris) ? uris : []).forEach(function (raw) {
			const u = String(raw || '').trim();
			if (!u) return;
			if (seen[u]) return;
			seen[u] = true;
			const k = this.encodeId(u);
			const v = String(cfg[k] || '');
			if (v !== 'quarantine' && v !== QUARANTINE_CAT_ID && v !== QUARANTINE_CAT) return;
			const pk = this.prevCategoryKey(u);
			const prev = catIdOf(cfg[pk]);
			delete cfg[k];
			delete cfg[pk];
			if (prev && prev !== 'quarantine' && prev !== QUARANTINE_CAT_ID) cfg[k] = prev;
			changed++;
		}, this);
		if (changed) {
			mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
			this.config = cfg;
		}
		return changed;
	} catch (e) {
		try { this.logger.error('[radio-for-me] reviveConfigCategories: ' + e.message); } catch (e2) {}
		return 0;
	}
};

// Стабильный id поля настроек для uri станции (без коллизий)
RadioForMe.prototype.encodeId = function (uri) {
	return 'cat_' + crypto.createHash('md5').update(String(uri)).digest('hex');
};

// v2.0.45: ключ сравнения потоков — адрес без схемы http/https и без учёта
// регистра. http и https одного адреса — один и тот же поток (сервер тот же,
// путь тот же): дубликаты ловятся и по схеме-двойнику
RadioForMe.prototype.streamKey = function (u) {
	return String(u || '').trim().replace(/^https?:\/\//i, '').toLowerCase();
};

// Из payload значение может прийти строкой или объектом {value, label}
RadioForMe.prototype.plainValue = function (v) {
	if (v && typeof v === 'object' && v.value !== undefined) return v.value;
	return v;
};

RadioForMe.prototype.toast = function (kind, msg) {
	try {
		this.commandRouter.pushToastMessage(kind, tStr('Мои радио'), tStr(msg));
	} catch (e) {}
};

// Долгая операция без промежуточных этапов: обновляем один тост, пока не
// придёт результат. Финальный тост отправляет вызывающий код после stop().
RadioForMe.prototype._startToastProgress = function (msg) {
	const self = this;
	return ToastProgress.startToastPulse({
		message: msg,
		emit: function (type, text) { self.toast(type, text); }
	});
};

// Правильные окончания: 1 станция, 2 станции, 5 станций
RadioForMe.prototype.stationWord = function (n) {
	const a = n % 10;
	const b = Math.floor((n % 100) / 10);
	if (a === 1 && b !== 1) return tStr('станция');
	if (a >= 2 && a <= 4 && b !== 1) return tStr('станции');
	return tStr('станций');
};

// Сравнение строк по алфавиту (русский, без учёта регистра)
RadioForMe.prototype.cmpRu = function (a, b) {
	const x = String(a || '').toLowerCase();
	const y = String(b || '').toLowerCase();
	if (x === y) return 0;
	try {
		const r = x.localeCompare(y, 'ru');
		if (r !== 0) return r;
	} catch (e) {}
	return x < y ? -1 : 1;
};

// ---------- Логотипы ----------

// Имя файла логотипа без расширения: хэш от uri станции
RadioForMe.prototype.logoFileBase = function (uri) {
	return 'logo_' + crypto.createHash('md5').update(String(uri)).digest('hex');
};

// Локальный файл логотипа (перебираем расширения) или null
RadioForMe.prototype.localLogoFile = function (uri) {
	const base = this.logoFileBase(uri);
	for (let i = 0; i < LOGO_EXTS.length; i++) {
		const full = path.join(IMAGES_DIR, base + '.' + LOGO_EXTS[i]);
		try {
			if (fs.existsSync(full)) return full;
		} catch (e) {}
	}
	return null;
};

// Ссылка для albumart в элементах списка или null
RadioForMe.prototype.volumioLogoUrl = function (uri) {
	const f = this.localLogoFile(uri);
	return f ? '/albumart?sourceicon=music_service/radio-for-me/images/' + path.basename(f) : null;
};

// ---------- Ручные логотипы ----------

// Список файлов картинок в папке images (по расширению)
RadioForMe.prototype.imageFiles = function () {
	try {
		const exts = ['.png', '.ico', '.svg', '.jpg', '.jpeg', '.gif'];
		return fs.readdirSync(IMAGES_DIR)
			.filter(function (f) {
				const e = String(f).toLowerCase();
				return exts.some(function (x) { return e.slice(-x.length) === x; });
			})
			.sort();
	} catch (e) {
		return [];
	}
};

// Логотип по коду станции (ключ = encodeId(uri)) или null
RadioForMe.prototype.logoByEnc = function (enc) {
	const sd = this.loadData();
	const logos = (sd.logos && typeof sd.logos === 'object') ? sd.logos : {};
	const file = logos[String(enc || '')];
	if (!file) return null;
	const clean = String(file).trim().replace(/[^a-zA-Z0-9._-]/g, '');
	if (!clean || clean.indexOf('.') === -1) return null;
	try {
		if (!fs.existsSync(path.join(IMAGES_DIR, clean))) return null;
	} catch (e) {
		return null;
	}
	return '/albumart?sourceicon=music_service/radio-for-me/images/' + clean;
};

// Сохранение логотипов из настроек: payload { rl_logo_<код>: "имя_файла.png" }
RadioForMe.prototype.saveLogos = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const sd = self.loadData();
		sd.logos = (sd.logos && typeof sd.logos === 'object') ? sd.logos : {};
		let changed = 0;
		Object.keys(payload || {}).forEach(function (k) {
			if (String(k).indexOf('rl_logo_') !== 0) return;
			const enc = String(k).slice(8);
			if (!enc) return;
			const val = String(self.plainValue(payload[k]) || '').trim();
			const clean = val.replace(/[^a-zA-Z0-9._-]/g, '');
			if (!clean) {
				if (sd.logos[enc]) {
					delete sd.logos[enc];
					changed++;
				}
				return;
			}
			if (sd.logos[enc] !== clean) {
				sd.logos[enc] = clean;
				changed++;
			}
		});
		mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2));
		self.logger.info('[radio-for-me] сохранено привязок логотипов: ' + changed);
		self.toast('success', tStr('Логотипы сохранены. Обновите список станций (F5)'));
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] saveLogos: ' + e.stack);
		self.toast('error', tStr('Ошибка сохранения логотипов'));
		defer.reject(e);
	}
	return defer.promise;
};


// Картинка категории: файл из настроек (catImages) или null
RadioForMe.prototype.catImageUrl = function (catId) {
	const sd = this.loadData();
	const imgs = (sd.catImages && typeof sd.catImages === 'object') ? sd.catImages : {};
	const file = imgs[String(catId || '')];
	if (!file) return null;
	const clean = String(file).trim().replace(/[^a-zA-Z0-9._-]/g, '');
	if (!clean || clean.indexOf('.') === -1) return null;
	try {
		if (!fs.existsSync(path.join(IMAGES_DIR, clean))) return null;
	} catch (e) {
		return null;
	}
	return '/albumart?sourceicon=music_service/radio-for-me/images/' + clean;
};

// Сохранение картинок категорий из настроек: payload { rl_catimg_<id>: "имя_файла.png" }
RadioForMe.prototype.saveCatImages = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const sd = self.loadData();
		sd.catImages = (sd.catImages && typeof sd.catImages === 'object') ? sd.catImages : {};
		let changed = 0;
		Object.keys(payload || {}).forEach(function (k) {
			if (String(k).indexOf('rl_catimg_') !== 0) return;
			const cid = String(k).slice(10);
			if (!cid) return;
			const val = String(self.plainValue(payload[k]) || '').trim();
			const clean = val.replace(/[^a-zA-Z0-9._-]/g, '');
			if (!clean) {
				if (sd.catImages[cid]) {
					delete sd.catImages[cid];
					changed++;
				}
				return;
			}
			if (sd.catImages[cid] !== clean) {
				sd.catImages[cid] = clean;
				changed++;
			}
		});
		mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2));
		self.logger.info('[radio-for-me] сохранено картинок категорий: ' + changed);
		self.toast('success', tStr('Картинки категорий сохранены. Обновите список (F5)'));
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] saveCatImages: ' + e.stack);
		self.toast('error', tStr('Ошибка сохранения картинок категорий'));
		defer.reject(e);
	}
	return defer.promise;
};

// v2.0: сохранение языка интерфейса {ui_lang: ru|en}
RadioForMe.prototype.saveLanguage = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		let val = String(self.plainValue(payload.ui_lang) || '').toLowerCase();
		if (val !== 'ru' && val !== 'en') val = '';
		if (!val) {
			self.toast('info', tStr('Выберите язык: Русский или English'));
			defer.resolve({});
			return defer.promise;
		}
		CURRENT_LANG = val;
		try {
			const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
			let cfg = {};
			try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
			cfg.ui_lang = val;
			mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
		} catch (e) {}
		self.config = self.config || {};
		self.config.ui_lang = val;
		self.toast('success', tStr('Язык сохранён: ') + (val === 'en' ? 'English' : 'Русский') + tStr('. Обновите страницу (F5), чтобы перевести все секции'));
		self.logger.info('[radio-for-me] язык интерфейса: ' + val);
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] saveLanguage: ' + e.stack);
		self.toast('error', tStr('Ошибка сохранения языка'));
		defer.reject(e);
	}
	return defer.promise;
};
// v1.7.9: перезапуск Volumio из настроек (двухшаговое подтверждение)
RadioForMe.prototype.saveRestartCheck = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const confirmOn = (payload && payload.rstart_confirm !== undefined) ? !!self.plainValue(payload.rstart_confirm) : false;
		if (!confirmOn) {
			self.toast('info', tStr('Для перезапуска включите выключатель «Подтверждаю перезапуск» и нажмите «Сохранить»'));
			defer.resolve({});
			return defer.promise;
		}
		self.toast('info', tStr('Перезапуск Volumio через несколько секунд. Воспроизведение будет прервано'));
		self.logger.info('[radio-for-me] перезапуск Volumio запрошен из настроек');
		setTimeout(function () {
			try {
				require('child_process').exec('sudo systemctl restart volumio');
			} catch (eE) {
				self.logger.error('[radio-for-me] перезапуск не удался: ' + eE.message);
			}
		}, 5000);
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] saveRestartCheck: ' + e.stack);
		self.toast('error', tStr('Ошибка перезапуска'));
		defer.reject(e);
	}
	return defer.promise;
};

// v2.0.54: патч интерфейса плейлистов — статус, установка, снятие, автовосстановление
const PATCH_SCRIPT_URL = 'https://raw.githubusercontent.com/RAV62/volumio/main/plugins/radio-for-me/patches/patch_editfix.py';
const PATCH_PM = '/volumio/app/playlistManager.js';
const PATCH_I18N_DIRS = [
	'/volumio/app/i18n',
	'/volumio/http/www4/app/i18n',
	'/volumio/http/www3/app/i18n'
];
const PATCH_MANAGED_FILES = [PATCH_PM];
for (const d of PATCH_I18N_DIRS) {
	PATCH_MANAGED_FILES.push(d + '/strings_ru.json');
	PATCH_MANAGED_FILES.push(d + '/strings_en.json');
}
const PATCH_MANAGED_DIRS = ['/volumio/app'].concat(PATCH_I18N_DIRS);

RadioForMe.prototype.patchMarkerPresent = function () {
	try {
		const pm = fs.readFileSync(PATCH_PM, 'utf8');
		if (pm.indexOf('v-editfix') === -1) return false;
		let found = 0;
		for (const d of PATCH_I18N_DIRS) {
			for (const name of ['strings_ru.json', 'strings_en.json']) {
				const p = path.join(d, name);
				if (!fs.existsSync(p)) continue;
				const txt = fs.readFileSync(p, 'utf8');
				if (txt.indexOf('EDITFIX_UPDATED_TITLE') === -1) return false;
				found++;
			}
		}
		return found > 0;
	} catch (e) { return false; }
};

// Скрипт патча лежит в поставке; если его нет/он повреждён — скачиваем из GitHub.
RadioForMe.prototype.ensurePatchScript = function (cb) {
	const script = path.join(__dirname, 'patches', 'patch_editfix.py');
	let valid = false;
	try {
		const txt = fs.readFileSync(script, 'utf8');
		valid = txt.length > 500 && txt.indexOf('def install') !== -1;
	} catch (e) {}
	if (valid) { cb(null); return; }
	this.fetchText(PATCH_SCRIPT_URL, function (err, txt) {
		if (err || !txt || String(txt).length < 500 || String(txt).indexOf('def install') === -1) {
			cb(err || new Error('patch script download failed'));
			return;
		}
		try {
			fs.mkdirSync(path.dirname(script), { recursive: true });
			fs.writeFileSync(script, String(txt));
			cb(null);
		} catch (e) { cb(e); }
	});
};

RadioForMe.prototype.scheduleVolumioRestart = function (delayMs) {
	setTimeout(function () {
		try { require('child_process').exec('sudo systemctl restart volumio'); } catch (e) {}
	}, typeof delayMs === 'number' ? delayMs : 5000);
};

// Патчу нужны права root на словари Volumio. В Volumio пользователь volumio
// не имеет NOPASSWD для python3, но имеет для /bin/chmod. Поэтому на время
// запуска скрипта временно открываем запись на целевые файлы/каталоги, а затем
// возвращаем прежние права. Скрипт при этом запускается от volumio.
RadioForMe.prototype.runPatchScript = function (args, cb) {
	const self = this;
	const cp = require('child_process');
	const script = path.join(__dirname, 'patches', 'patch_editfix.py');
	const argv = String(args || '').trim() === '--remove' ? ['--remove'] : [];
	self.ensurePatchScript(function (eScript) {
		if (eScript) {
			try { self.logger.error('[radio-for-me] patch script: ' + (eScript.message || eScript)); } catch (eL) {}
			cb(eScript, '');
			return;
		}
		const chmodTargets = [];
		const restore = [];
		const consider = function (p, isDir) {
			try {
				if (!fs.existsSync(p)) return;
				const st = fs.statSync(p);
				if (isDir && !st.isDirectory()) return;
				if (!isDir && !st.isFile()) return;
				try { fs.accessSync(p, fs.constants.W_OK); return; } catch (eA) {}
				restore.push({ path: p, mode: st.mode & 0o777 });
				chmodTargets.push(p);
			} catch (e) {}
		};
		PATCH_MANAGED_DIRS.forEach(function (p) { consider(p, true); });
		PATCH_MANAGED_FILES.forEach(function (p) { consider(p, false); });

		const restoreModes = function (done) {
			if (!restore.length) { done(''); return; }
			const warnings = [];
			let i = 0;
			const next = function () {
				if (i >= restore.length) { done(warnings.join('; ')); return; }
				const r = restore[i++];
				cp.execFile('sudo', ['-n', '/bin/chmod', r.mode.toString(8), r.path], { timeout: 15000 }, function (eR) {
					if (eR) warnings.push(r.path + ': ' + (eR.message || eR));
					next();
				});
			};
			next();
		};
		const runPython = function () {
			cp.execFile('python3', [script].concat(argv), { cwd: __dirname, timeout: 60000, maxBuffer: 2 * 1024 * 1024 }, function (errP, so, se) {
				const out = String(so || '') + String(se || '');
				restoreModes(function (restoreWarn) {
					if (restoreWarn) {
						try { self.logger.warn('[radio-for-me] patch: restore permissions: ' + restoreWarn); } catch (eW) {}
					}
					cb(errP, out + (restoreWarn ? '\nWARN restore permissions: ' + restoreWarn : ''));
				});
			});
		};
		if (chmodTargets.length) {
			cp.execFile('sudo', ['-n', '/bin/chmod', 'o+w'].concat(chmodTargets), { timeout: 15000 }, function (errC) {
				if (errC) { cb(errC, ''); return; }
				runPython();
			});
		} else {
			runPython();
		}
	});
};

RadioForMe.prototype.savePatchFlag = function (val) {
	try {
		const f = this.activeConfigPath();
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
		cfg.editfix_enable = !!val;
		mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
	} catch (e) {
		try { this.logger.error('[radio-for-me] savePatchFlag: ' + e.message); } catch (e2) {}
	}
	this.config = this.config || {};
	this.config.editfix_enable = !!val;
};

RadioForMe.prototype.saveEditfixSwitch = function (payload) {
	const self = this;
	const defer = libQ.defer();
	let pulse = null;
	try {
		const raw = (payload && payload.editfix_switch !== undefined) ? self.plainValue(payload.editfix_switch) : undefined;
		const on = (raw === true || raw === 'true' || raw === 1 || raw === '1');
		if (self._patchBusy) {
			self.toast('info', 'Операция с патчем уже идёт — дождитесь тоста');
			defer.resolve({});
			return defer.promise;
		}
		if (on) {
			if (self.patchMarkerPresent()) {
				self.savePatchFlag(true);
				self.toast('info', 'Патч уже установлен — включение подтверждено');
				defer.resolve({});
				return defer.promise;
			}
			pulse = self._startToastProgress('Устанавливаю патч интерфейса плейлистов…');
			pulse.start();
			self._patchBusy = true;
			self.runPatchScript('', function (err, out) {
				pulse.stop();
				self._patchBusy = false;
				try { self.logger.info('[radio-for-me] installPatch:\n' + out); } catch (eL) {}
				if (err || out.indexOf('ОТКАЗ') !== -1) {
					self.toast('error', 'Патч не установлен: скрипт не найден или не запустился');
					defer.resolve({});
					return;
				}
				if (!self.patchMarkerPresent()) {
					self.toast('warning', 'Патч частично не применился — детали в журнале');
					defer.resolve({});
					return;
				}
				self.savePatchFlag(true);
				self.toast('success', 'Патч установлен. Volumio перезапустится через несколько секунд');
				self.scheduleVolumioRestart(5000);
				defer.resolve({});
			});
			return defer.promise;
		}
		// выключение
		if (!self.patchMarkerPresent()) {
			self.savePatchFlag(false);
			defer.resolve({});
			return defer.promise;
		}
		pulse = self._startToastProgress('Убираю патч интерфейса плейлистов…');
		pulse.start();
		self._patchBusy = true;
		self.runPatchScript('--remove', function (err, out) {
			pulse.stop();
			self._patchBusy = false;
			try { self.logger.info('[radio-for-me] removePatch:\n' + out); } catch (eL) {}
			if (err || out.indexOf('ОТКАЗ') !== -1) {
				self.toast('error', 'Патч снять не удалось — детали в журнале');
				defer.resolve({});
				return;
			}
			self.savePatchFlag(false);
			self.toast('success', 'Патч удалён. Volumio перезапустится через несколько секунд');
			self.scheduleVolumioRestart(5000);
			defer.resolve({});
		});
		return defer.promise;
	} catch (e) {
		if (pulse) pulse.stop();
		self.logger.error('[radio-for-me] saveEditfixSwitch: ' + e.stack);
		self.toast('error', 'Ошибка операции с патчем');
		defer.reject(e);
		return defer.promise;
	}
};

// v2.0.54: проверка патча при старте. Маркер есть — тишина. Маркера нет:
// выключатель включён — тихо восстанавливаем с тостом и перезапуском;
// выключен — тишина (сознательный отказ уважаем), статус виден в «Обновлениях»
RadioForMe.prototype.checkPatchOnStart = function () {
	const self = this;
	if (self.patchMarkerPresent()) return;
	let auto = false;
	try { auto = self.readConfig().editfix_enable === true; } catch (e) {}
	if (!auto) return;
	self.logger.warn('[radio-for-me] editfix: патч слетел (обновление Volumio?) — восстанавливаю');
	self._patchBusy = true;
	self.runPatchScript('', function (err, out) {
		self._patchBusy = false;
		try { self.logger.info('[radio-for-me] editfix restore:\n' + out); } catch (eL) {}
		if (err || out.indexOf('ОТКАЗ') !== -1 || !self.patchMarkerPresent()) {
			self.toast('warning', 'Патч восстановить не удалось — включите «Установить патч» в секции «Обновления»');
			return;
		}
		self.toast('success', 'Патч восстановлен. Volumio перезапустится через несколько секунд');
		self.scheduleVolumioRestart(5000);
	});
};

// ---------- Конфигурация ----------


RadioForMe.prototype.getUIConfig = function () {
	const self = this;
	const defer = libQ.defer();

	// v2.0: актуализируем язык перед построением страницы
	self.applyLanguage();

	let uiconf;
	try {
		uiconf = JSON.parse(fs.readFileSync(path.join(__dirname, 'UIConfig.json'), 'utf8'));
	} catch (e) {
		uiconf = {
			id: 'radio-for-me',
			name: 'Мои радио',
			description: 'Категории радиостанций поверх «Мои веб-радио»',
			sections: []
		};
	}

	// Значения полей статических секций импортера
	if (uiconf.sections && uiconf.sections.length >= 4) {
		uiconf.sections[0].content[0].value = '';
		uiconf.sections[0].content[1].value = this.config.merge_mode === true;
		uiconf.sections[2].content[0].value = this.config.export_url || EXPORT_URL;
		uiconf.sections[2].content[1].value = this.config.archive_url || ARCHIVE_URL;
		// v1.6: ссылка на плейлист M3U — только для чтения
		uiconf.sections[2].content.push({
			id: 'export_m3u_url',
			type: 'text',
			element: 'text',
			label: tStr('Плейлист M3U (стандартный формат с категориями)'),
			description: M3U_URL
		});
	}

	// v1.7.11: секция «Источник восстановления» упразднена — выбор источника
	// теперь в выпадающем списке секции «Восстановление из архива»


	const data = this.loadData();

	// Результаты последних операций — из расширенных данных (stations-data.json)
	let lastCheckInfo = tStr('проверок ещё не было');
	let lastImportInfo = tStr('импортов ещё не было');
	try {
		const dd = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
		if (dd && dd.lastCheck) lastCheckInfo = String(dd.lastCheck);
		if (dd && dd.lastImport) lastImportInfo = String(dd.lastImport);
	} catch (e) {}

	this.getNativeStations().then(function (stations) {
		// Счётчики станций по категориям — единый источник для всех секций
		const counts = {};
		stations.forEach(function (s) {
			const c = self.categoryOf(s.uri, data) || 'unsorted';
			counts[c] = (counts[c] || 0) + 1;
		});

				// статические секции импортера остаются, библиотечные дописываются после них

		// v1.7.0: единая секция «Категории» — добавление, переименование, удаление
		const pcat = (data.pendingCatDelete && typeof data.pendingCatDelete === 'object') ? data.pendingCatDelete : {};
		const catOptions = [{ value: '', label: tStr('— выберите —') }].concat(
			data.categories.slice().sort(function (a, b) { return self.cmpRu(a.label, b.label); }).map(function (c) {
				const n = counts[c.id] || 0;
				const mark = pcat[c.id] ? '🗑 ' : '';
				return { value: String(c.id || ''), label: mark + c.label + ' — ' + n + ' ' + self.stationWord(n) };
			})
		);
		catOptions.push({ value: '__new_cat__', label: tStr('➕ Новая категория') });
		uiconf.sections.push({
			id: 'radio_library_section_cats',
			element: 'section',
			label: tStr('Категории'),
			icon: 'fa fa-tags',
			description: tStr('Добавить: «➕ Новая категория» + имя. Переименовать: категория + новое имя. Удалить: категория + пустое имя + «Подтверждаю удаление», затем «Сохранить» ещё раз в течение минуты. ИЗОЛЯТОР удалить и переименовать нельзя; категории с привязанными станциями не удаляются. После операции откройте настройки заново (F5).'),
			content: [
				{
					id: 'combo_sel',
					type: 'select',
					element: 'select',
					label: tStr('Категория или действие'),
					value: { value: '', label: tStr('— выберите —') },
					options: catOptions
				},
				{
					id: 'combo_name',
					type: 'text',
					element: 'input',
					label: tStr('Название (новое имя или имя новой категории)'),
					value: ''
				},
				{
					id: 'combo_confirm',
					type: 'switch',
					element: 'switch',
					label: tStr('Подтверждаю удаление'),
					description: tStr('Только для удаления категории: выберите её в списке выше, оставьте «Название» пустым и нажмите «Сохранить». Затем, не выключая выключатель, нажмите «Сохранить» ещё раз в течение минуты.'),
					value: false
				}
			],
			onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'categoryComboSave' },
			saveButton: { label: tStr('Сохранить'), data: ['combo_sel', 'combo_name', 'combo_confirm'] }
		});

		// Секция назначения категорий
		const sec = {
			id: 'radio_library_section_assign',
			element: 'section',
			label: tStr('Назначение Категорий и удаление станций'),
			icon: 'fa fa-microphone',
			description: tStr('Для каждой станции выберите категорию и нажмите «Сохранить». Для удаления пометьте станцию пунктом «🗑 Удалить станцию» и нажмите «Сохранить», затем включите «Подтверждаю удаление» и нажмите «Сохранить» ещё раз в течение минуты.'),
			content: [],
			onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveCategories' },
			saveButton: { label: tStr('Сохранить'), data: [] }
		};

		if (!stations.length) {
			sec.content.push({
				id: 'rl_no_stations',
				type: 'text',
				element: 'text',
				label: 'Внимание',
				description: tStr('Станций пока нет. Добавьте их в разделе «Мои веб-радио» через «+».')
			});
		} else {
			// v1.6.3: сортировка строк — по категории (алфавит), внутри категории — по названию;
			// «Без категории» — в конце списка
			const catLabelOf = function (st) {
				const c = self.categoryOf(st.uri, data) || 'unsorted';
				if (c === 'unsorted') return tStr('Без категории');
				if (c === QUARANTINE_CAT_ID) return QUARANTINE_CAT;
				const cat = data.categories.filter(function (x) { return x.id === c; })[0];
				return cat ? cat.label : c;
			};
			stations.slice().sort(function (a, b) {
				const ca = catLabelOf(a);
				const cb = catLabelOf(b);
				const ga = (self.categoryOf(a.uri, data) || 'unsorted') === 'unsorted' ? 1 : 0;
				const gb = (self.categoryOf(b.uri, data) || 'unsorted') === 'unsorted' ? 1 : 0;
				if (ga !== gb) return ga - gb;
				const cc = self.cmpRu(ca, cb);
				if (cc !== 0) return cc;
				return self.cmpRu(a.name, b.name);
			}).forEach(function (s) {
				const options = [{ value: 'unsorted', label: 'Без категории' }];
				data.categories.forEach(function (c) {
					options.push({ value: c.id, label: c.label });
				});
				// v1.6.3: категории в выпадающем списке — по алфавиту (ИЗОЛЯТОР в конце)
				const rest = options.splice(1, options.length - 1);
				rest.sort(function (a, b) { return self.cmpRu(a.label, b.label); });
				options.push.apply(options, rest);
				// v1.6.3: псевдопункт удаления — пометка станции, удаляет кнопка секции ниже
				options.push({ value: '__delete__', label: tStr('🗑 Удалить станцию') });

				let current = self.categoryOf(s.uri, data) || 'unsorted';
				let knownLabel = 'Без категории';
				options.forEach(function (o) { if (o.value === current) knownLabel = o.label; });
				if (current !== 'unsorted' && knownLabel === 'Без категории') current = 'unsorted';

				const fid = self.encodeId(s.uri);
				// v1.6.3: помеченная к удалению станция показывает псевдопункт
				if (data.pendingDelete && data.pendingDelete[fid]) {
					current = '__delete__';
					knownLabel = tStr('🗑 Удалить станцию');
				}
				sec.content.push({
					id: fid,
					type: 'select',
					element: 'select',
					label: s.name,
					value: { value: current, label: knownLabel },
					options: options
				});
				sec.saveButton.data.push(fid);
			});
		}

		// v1.6.4: выключатель подтверждения удаления — виден всегда, по умолчанию выключен
		sec.content.push({
			id: 'rl_del_confirm',
			type: 'switch',
			element: 'switch',
			label: tStr('Подтверждаю удаление'),
			description: tStr('Пометите станции пунктом «🗑 Удалить станцию» и нажмите «Сохранить». Затем включите этот выключатель и нажмите «Сохранить» ещё раз в течение минуты — помеченные станции будут удалены. После удаления выключите его.'),
			value: false
		});
		sec.saveButton.data.push('rl_del_confirm');

		uiconf.sections.push(sec);

		// Секция «Логотипы станций» — выбор файла из папки images
		if (stations.length) {
			const files = self.imageFiles();
			const logoOptions = [{ value: '', label: tStr('— без логотипа —') }].concat(
				files.map(function (f) { return { value: f, label: f }; })
			);
			const logsec = {
				id: 'radio_library_section_logos',
				element: 'section',
				label: tStr('Логотипы станций'),
				icon: 'fa fa-image',
				description: files.length
					? tStr('Чтобы добавить новые логотипы станций, положите файлы PNG 1000×1000 пикселей в корень USB-носителя и нажмите «Восстановить»: они попадут в папку images плагина (файлы с существующими именами не заменяются). Затем привяжите файлы к станциям в списках ниже и нажмите «Сохранить». «Без логотипа» — убрать ручной логотип.')
					: tStr('В папке images пока нет картинок. Чтобы добавить новые, положите файлы PNG 1000×1000 пикселей в корень USB-носителя и нажмите «Восстановить» в секции «Восстановление из архива».'),
				content: [],
				onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveLogos' },
				saveButton: { label: tStr('Сохранить'), data: [] }
			};
			// v1.6.3: список логотипов отсортирован по названию станции
			stations.slice().sort(function (a, b) { return self.cmpRu(a.name, b.name); }).forEach(function (s) {
				const fid = 'rl_logo_' + self.encodeId(s.uri);
				const cur = String((data.logos && data.logos[fid.slice(8)]) || '');
				let curLabel = tStr('— без логотипа —');
				if (cur) {
					const known = files.filter(function (f) { return f === cur; })[0];
					if (known) {
						curLabel = known;
					} else {
						logoOptions.push({ value: cur, label: cur + tStr(' (файла нет)') });
						curLabel = cur + tStr(' (файла нет)');
					}
				}
				logsec.content.push({
					id: fid,
					type: 'text',
					element: 'select',
					label: s.name,
					value: { value: cur, label: curLabel },
					options: logoOptions
				});
				logsec.saveButton.data.push(fid);
			});
			uiconf.sections.push(logsec);
		}

		// Секция «Картинки категорий» — выбор файла из папки images для плиток в сетке
		if (data.categories.length) {
			const files = self.imageFiles();
			const catOptions = [{ value: '', label: tStr('— без картинки —') }].concat(
				files.map(function (f) { return { value: f, label: f }; })
			);
			const cimg = (data.catImages && typeof data.catImages === 'object') ? data.catImages : {};
			const cimgsec = {
				id: 'radio_library_section_catimages',
				element: 'section',
				label: tStr('Картинки категорий'),
				icon: 'fa fa-picture-o',
				description: files.length
					? tStr('Выберите картинку для плитки категории в виде «Сетка». «Без картинки» — вернёт иконку микрофона. Из интернета ничего не скачивается.')
					: tStr('В папке images пока нет картинок. Положите туда файлы (png, ico, svg, jpg, gif) и зайдите в настройки плагина заново.'),
				content: [],
				onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveCatImages' },
				saveButton: { label: tStr('Сохранить'), data: [] }
			};
			const catsSorted = data.categories.slice().sort(function (a, b) {
				return self.cmpRu(a.label, b.label);
			});
			catsSorted.forEach(function (cat) {
				const fid = 'rl_catimg_' + cat.id;
				const cur = String(cimg[cat.id] || '');
				let curLabel = tStr('— без картинки —');
				if (cur) {
					const known = files.filter(function (f) { return f === cur; })[0];
					if (known) {
						curLabel = known;
					} else {
						catOptions.push({ value: cur, label: cur + tStr(' (файла нет)') });
						curLabel = cur + tStr(' (файла нет)');
					}
				}
				cimgsec.content.push({
					id: fid,
					type: 'text',
					element: 'select',
					label: cat.label,
					value: { value: cur, label: curLabel },
					options: catOptions
				});
				cimgsec.saveButton.data.push(fid);
			});
			uiconf.sections.push(cimgsec);
		}
		// v2.0.39: секция «Обслуживание списков» удалена — автоочистка
		// осиротевших привязок привязана к кнопке проверки станций

		// v1.7.9: секция «Обслуживание» — перезапуск Volumio с подтверждением
		uiconf.sections.push({
			id: 'radio_library_section_maint',
			element: 'section',
			label: 'Обслуживание',
			icon: 'fa fa-power-off',
			description: tStr('Перезапуск службы Volumio без терминала: включите выключатель и нажмите «Сохранить». Рестарт прервёт воспроизведение; интерфейс оживёт сам через 20–40 секунд.'),
			content: [
				{ id: 'rstart_confirm', type: 'switch', element: 'switch', label: tStr('Подтверждаю перезапуск'), description: tStr('После сохранения рестарт произойдёт через 5 секунд. При следующем открытии настроек выключатель верните в выключенное состояние.'), value: false }
			],
			onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveRestartCheck' },
			saveButton: { label: tStr('Сохранить'), data: ['rstart_confirm'] }
		});

		// v2.0: секция «Язык интерфейса» — по умолчанию English, выбор сохраняется
		uiconf.sections.push({
			id: 'radio_library_section_lang',
			element: 'section',
			label: tStr('Язык интерфейса'),
			icon: 'fa fa-language',
			description: tStr('По умолчанию — English. Выберите язык и нажмите «Сохранить», затем обновите страницу (F5).'),
			content: [
				{
					id: 'ui_lang',
					type: 'select',
					element: 'select',
					label: tStr('Язык интерфейса'),
					value: { value: CURRENT_LANG, label: CURRENT_LANG === 'en' ? 'English' : 'Русский' },
					options: [
						{ value: 'ru', label: 'Русский' },
						{ value: 'en', label: 'English' }
					]
				}
			],
			onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveLanguage' },
			saveButton: { label: 'Сохранить', data: ['ui_lang'] }
		});

		// v2.0.63: секция «Зеркало данных» — ручное восстановление из /data/rfm-mirror
		uiconf.sections.push({
			id: 'radio_library_section_mirror',
			element: 'section',
			label: tStr('Зеркало данных'),
			icon: 'fa fa-database',
			description: tStr('Автоматическая копия данных плагина в /data/rfm-mirror. Кнопка возвращает из неё stations.json, stations-data.json, config.json, native-my-web-radio.json, spb.json и картинки; текущие файлы сохраняются с суффиксом .bak. После восстановления перезапустите Volumio.'),
			content: [
				{
					id: 'mirror_restore_btn',
					type: 'button',
					element: 'button',
					label: tStr('Восстановить данные из зеркала'),
					value: tStr('Восстановить данные из зеркала'),
					onClick: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'restoreMirror' }
				}
			]
		});

		// v1.7.0: «О плагине» — в самом конце списка секций, с версией и датой релиза
		const relDate = PLUGIN_RELEASE_DATE.split('-').reverse().join('.');

		// v2.0.41: секция «ИЗОЛЯТОР потоков» — обзор, оживление, проба,
		// замена адреса, добавление резерва, удаление карантинного потока
		(function () {
			const qzData = readDataFile();
			let qzAll = 0;
			let qzDead = 0;
			const qzOptions = [];
			qzData.stations.slice().sort(function (x, y) { return self.cmpRu(x && x.name, y && y.name); }).forEach(function (r) {
				if (!r || !r.uri) return;
				const dead = (r.deadStreams && typeof r.deadStreams === "object") ? r.deadStreams : {};
				const streams = [String(r.uri).trim()]
					.concat(Array.isArray(r.alternates) ? r.alternates.map(function (a) { return String(a).trim(); }) : [])
					.filter(function (u, k, arr) { return u && arr.indexOf(u) === k; });
				streams.forEach(function (u, k) {
					qzAll++;
					let label = (r.name || r.uri) + " — " + (k === 0 ? tStr("Основной поток") : tStr("Резерв ") + k);
					if (dead[u]) { qzDead++; label += tStr(" — в карантине с ") + dead[u]; }
					qzOptions.push({ value: u, label: label });
				});
			});
			uiconf.sections.push({
				id: "radio_library_section_quar",
				element: "section",
				label: tStr("ИЗОЛЯТОР потоков"),
				icon: "fa fa-life-ring",
				description: tStr("Обзор карантинных потоков — только чтение, строки обновляются при открытии настроек. «Поток»: выбор потока любой станции (карантинные помечены датой). «Адрес»: пусто — операция по выбранному потоку; вписанный адрес используется в «Заменить адрес» и «Добавить резерв». «Действие»: Оживить — снять карантин; Проверить поток — проба выбранного потока; Заменить адрес — у выбранного резерва; Добавить резерв — к станции выбранного потока (с пробой); Удалить поток — только карантинный. Сделать первичным — выбранный резерв становится первичным адресом станции: бывший первичный остаётся резервом (карантинные пометки сохраняются), привязки категории и логотипа переносятся на новый адрес. Первичный адрес напрямую не заменяется и не удаляется — сменить его можно только этим действием. Удалить поток по первичному адресу осиротевшей станции (её нет в «Мои веб-радио») удаляет запись станции целиком. Адрес, отличающийся от существующего потока только схемой (http/https), считается дубликатом — «Заменить адрес» и «Добавить резерв» его отклоняют. После операции откройте настройки заново (F5)."),
				content: [
					{ id: "qz_overview", type: "text", element: "text", label: tStr("Потоков в карантин: "), description: qzDead + " / " + qzAll },
					{ id: "qz_stream", type: "select", element: "select", label: tStr("Поток (станция — адрес)"), value: { value: "", label: tStr("— выберите —") }, options: qzOptions },
					{ id: "qz_addr", type: "text", element: "input", label: tStr("Адрес"), value: "" },
					{ id: "qz_action", type: "select", element: "select", label: tStr("Действие"), value: { value: "", label: tStr("— выберите —") }, options: [
						{ value: "revive", label: tStr("Оживить") },
						{ value: "check", label: tStr("Проверить поток") },
						{ value: "replace", label: tStr("Заменить адрес") },
						{ value: "add", label: tStr("Добавить резерв") },
						{ value: "delete", label: tStr("Удалить поток") },
						{ value: "makePrimary", label: tStr("Сделать первичным") }
					] }
				],
				onSave: { type: "controller", endpoint: "music_service/radio-for-me", method: "quarantineAction" },
				saveButton: { label: tStr("Сохранить"), data: ["qz_stream", "qz_addr", "qz_action"] }
			});
		})();

		// v2.0.6: секция «Обновления» — перед «О плагине»
		const upInfo = (function () {
			try {
				const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
				const cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
				return (cfg && cfg.upd_github && cfg.upd_github.version) ? cfg.upd_github : null;
			} catch (e) { return null; }
		})();
		const upNote = upInfo
			? tStr('На GitHub: ') + upInfo.version + (upInfo.date ? tStr(' от ') + upInfo.date.split('-').reverse().join('.') : '')
			: tStr('ещё не проверяли');
		const patchInstalled = self.patchMarkerPresent();
		let cfgRead = {};
		try { cfgRead = self.readConfig(); } catch (eRd) {}
		uiconf.sections.push({
			id: 'radio_library_section_updates',
			element: 'section',
			label: tStr('Обновления'),
			icon: 'fa fa-refresh',
			description: tStr('Обновление из GitHub заменяет только файлы кода: станции, категории, логотипы и настройки не затрагиваются. «Проверить обновления» показывает обе версии — локальную и на GitHub с датой релиза, «Обновить» — сохраняет прежние файлы кода в .bak-копии и заменяет файлы кода; затем перезапустите Volumio в секции «Обслуживание».'),
			content: [
				{ id: 'upd_local_ver', type: 'text', element: 'text', label: tStr('Установлена'), description: PLUGIN_VERSION + tStr(' от ') + relDate },
				{ id: 'upd_github_ver', type: 'text', element: 'text', label: tStr('На GitHub'), description: upNote },
				{ id: 'editfix_status', type: 'text', element: 'text', label: tStr('Патч интерфейса плейлистов'), description: patchInstalled ? tStr('патч установлен') : tStr('патч не установлен') },
			{ id: 'editfix_switch', type: 'switch', element: 'switch', label: tStr('Установить патч'), description: tStr('Патч правит системные файлы Volumio: тосты при редактировании веб-радио и заголовок формы. После обновления Volumio патч слетает — при включённом выключателе плагин восстановит его сам при старте (с перезапуском). Выключение снимает патч. После установки или снятия Volumio перезапустится автоматически.'), value: cfgRead.editfix_enable === true },
				{ id: 'upd_check_btn', type: 'button', element: 'button', label: tStr('Проверить обновления'), value: tStr('Проверить обновления'), onClick: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'checkUpdates' } },
				{ id: 'upd_install_btn', type: 'button', element: 'button', label: tStr('Обновить'), value: tStr('Обновить'), onClick: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'updateNow' } }
			],
			onSave: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'saveEditfixSwitch' },
			saveButton: { label: tStr('Сохранить'), data: ['editfix_switch'] }
		});
		uiconf.sections.push({
			id: 'radio_library_section_info',
			element: 'section',
			label: 'О плагине — ' + PLUGIN_VERSION + ' (' + relDate + ')',
			icon: 'fa fa-info-circle',
			description: tStr('Станции хранятся в нативных «Мои веб-радио». Управление категориями — секция «Категории», назначения и удаление станций — секция «Назначение Категорий и удаление станций». После каждой операции зайдите в настройки заново (F5), чтобы увидеть свежие списки.'),
			content: [
				{ id: 'radio_library_info_0', type: 'text', element: 'text', label: 'Версия', description: PLUGIN_VERSION + tStr(' от ') + relDate },
				{ id: 'radio_library_info_1', type: 'text', element: 'text', label: tStr('Станций в базе'), description: String(stations.length) },
				{ id: 'radio_library_info_2', type: 'text', element: 'text', label: 'Категорий', description: String(data.categories.length) },
				{ id: 'radio_library_info_3', type: 'text', element: 'text', label: tStr('Список категорий'), description: data.categories.map(function (c) { return c.label; }).join(', ') || tStr('нет') },
				{ id: 'radio_library_info_4', type: 'text', element: 'text', label: tStr('Последняя проверка'), description: lastCheckInfo },
				{ id: 'radio_library_info_5', type: 'text', element: 'text', label: tStr('Последний импорт'), description: lastImportInfo }
			]
		});

		// v1.6.3: названия секций и кнопок задаём в рантайме — UIConfig.json не трогаем
		try {
			uiconf.sections.forEach(function (secR) {
				if (!secR) return;
				let blob = '';
				try { blob = JSON.stringify(secR); } catch (e) {}
				// v1.7.5: пиктограммы статических секций — в UIConfig.json их не было;
				// подбираем по методу секции, остальным — нейтральная шестерёнка
				// v1.7.5b: иконка в UIConfig.json могла прийти без префикса «fa » —
				// такой класс не отрисовывается; дополняем префикс, если его нет
				if (secR.icon && String(secR.icon).indexOf('fa ') !== 0) { secR.icon = 'fa ' + secR.icon; }
				else if (!secR.icon) {
					if (blob.indexOf('savePlaylist') !== -1) secR.icon = 'fa fa-download';
					else if (blob.indexOf('checkExisting') !== -1) secR.icon = 'fa fa-check-circle-o';
					else if (blob.indexOf('exportList') !== -1) secR.icon = 'fa fa-upload';
					else if (blob.indexOf('restoreLibrary') !== -1) secR.icon = 'fa fa-undo';
					else secR.icon = 'fa fa-cog';
				}
				if (blob.indexOf('exportList') !== -1) {
					secR.label = tStr('Экспортировать Play-List и Backup');
					secR.description = tStr('Создаёт плейлист M3U, JSON-выгрузку и ZIP-архив: станции «МОИ РАДИО», категории, логотипы, резервы и настройки. Ссылки на файлы — в полях ниже, их можно открыть и сохранить.');
					(secR.content || []).forEach(function (it) {
						if (it && it.element === 'button') {
							it.value = tStr('Экспорт');
							if ('label' in it) it.label = tStr('Экспорт');
						}
					});
				}
				if (blob.indexOf('restoreLibrary') !== -1) {
					secR.label = tStr('Восстановление из архива');
					secR.description = tStr('Возвращает снимок библиотеки из ZIP-архива экспорта: станции «МОИ РАДИО», категории, логотипы, резервы и настройки. Вставьте USB-носитель с архивом — он появится в списке источников (или нажмите «Поиск»), выберите источник и нажмите «Восстановить». Архив создаётся кнопкой «Экспорт» и сам записывается на все подключённые носители (radio-images-backup.zip в корне). Текущее состояние библиотеки перед восстановлением сохраняется в резервные копии .bak. Подробности операций — в файле restore-report.txt в папке плагина. После «Поиск» обновите страницу (F5), чтобы новые источники появились в списке.');
					(secR.content || []).forEach(function (it) {
						if (it && it.element === 'button') {
							it.value = tStr('Восстановить');
							if ('label' in it) it.label = tStr('Восстановить');
						}
					});
					// v1.7.12: кнопка «Восстановить» — секционная (внизу секции),
					// её нажатие отправляет и выбранное значение списка источников
					for (let bi = secR.content.length - 1; bi >= 0; bi--) {
						if (secR.content[bi] && secR.content[bi].element === 'button') secR.content.splice(bi, 1);
					}
					const srcs = self.scanArchiveSources();
					let savedId = '';
					try { savedId = String(self.readConfig().restore_source_id || ''); } catch (eS2) {}
					const srcOpts = [];
					let curOpt = { value: '', label: srcs.length ? tStr('— выберите источник —') : tStr('— архивов нет: вставьте носитель и нажмите «Поиск» —') };
					for (let si = 0; si < srcs.length; si++) {
						srcOpts.push({ value: srcs[si].id, label: srcs[si].label });
						if (srcs[si].id === savedId) curOpt = { value: srcs[si].id, label: srcs[si].label };
					}
					secR.content.push({
						id: 'rl_restore_source',
						type: 'select',
						element: 'select',
						label: tStr('Источник архива'),
						value: curOpt,
						options: [curOpt].concat(srcOpts.filter(function (o) { return o.value !== curOpt.value; }))
					});
					secR.onSave = { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'restoreLibrary' };
					secR.saveButton = { label: tStr('Восстановить'), data: ['rl_restore_source'] };
					secR.content.push({
						id: 'rl_rescan_btn',
						type: 'button',
						element: 'button',
						label: tStr('Поиск'),
						value: tStr('Поиск'),
						onClick: { type: 'controller', endpoint: 'music_service/radio-for-me', method: 'rescanArchiveSources' }
					});
				}
			});
		} catch (eRen) {}
		defer.resolve(trUiconf(uiconf));
	}).fail(function () {
		defer.resolve(trUiconf(uiconf));
	});

	return defer.promise;
};

// ---------- Методы сохранения ----------

// v1.7.0: единое сохранение секции «Категории» (добавление / переименование / удаление)
// payload: {combo_sel, combo_name, combo_confirm}
// Правила: ИЗОЛЯТОР нельзя удалить и переименовать; категорию с привязанными
// станциями удалить нельзя — проверка выполняется на обоих шагах подтверждения.
RadioForMe.prototype.categoryComboSave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const sel = String(self.plainValue(payload.combo_sel) || '').trim();
		const name = String(self.plainValue(payload.combo_name) || '').trim();
		const confirmOn = (payload && payload.combo_confirm !== undefined) ? !!self.plainValue(payload.combo_confirm) : false;
		const nowTs = Date.now();

		if (!sel) {
			self.toast('info', tStr('Выберите категорию или «➕ Новая категория»'));
			defer.resolve({});
			return defer.promise;
		}

		const sd = self.loadData();
		sd.pendingCatDelete = (sd.pendingCatDelete && typeof sd.pendingCatDelete === 'object') ? sd.pendingCatDelete : {};

		// Новая категория
		if (sel === '__new_cat__') {
			if (!name) {
				self.toast('info', tStr('Впишите имя новой категории и нажмите «Сохранить»'));
				defer.resolve({});
				return defer.promise;
			}
			if (sd.categories.some(function (c) { return c.label === name; })) {
				self.toast('error', tStr('Категория «') + name + tStr('» уже есть'));
				defer.resolve({});
				return defer.promise;
			}
			if (confirmOn) {
				self.toast('info', tStr('Выключатель «Подтверждаю удаление» включён, а создаётся категория — выключите его'));
			}
			const id = 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1000).toString(36);
			sd.categories.push({ id: id, label: name });
			mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
			self.logger.info('[radio-for-me] категория добавлена: ' + name);
			self.toast('success', tStr('Категория «') + name + tStr('» добавлена. Откройте настройки плагина заново (F5)'));
			defer.resolve({});
			return defer.promise;
		}

		const cat = sd.categories.filter(function (c) { return String(c.id) === sel; })[0];
		if (!cat) {
			self.toast('error', tStr('Категория не найдена. Обновите страницу настроек'));
			defer.resolve({});
			return defer.promise;
		}

		const isQuarantine = (cat.id === QUARANTINE_CAT_ID) || (cat.label === QUARANTINE_CAT);

		// Удаление: выключатель включён, название пустое
		if (confirmOn && !name) {
			if (isQuarantine) {
				self.toast('error', tStr('Категорию ИЗОЛЯТОР удалить нельзя'));
				defer.resolve({});
				return defer.promise;
			}
			self.getNativeStations().then(function (stations) {
				try {
					const used = {};
					stations.forEach(function (s) {
						const c = self.categoryOf(s.uri, sd) || 'unsorted';
						used[c] = (used[c] || 0) + 1;
					});
					if (used[cat.id]) {
						delete sd.pendingCatDelete[cat.id];
						mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
						self.toast('info', tStr('«') + cat.label + tStr('» не удалена: в ней ') + used[cat.id] + ' ' + self.stationWord(used[cat.id]) + tStr('. Сначала переведите ') + (used[cat.id] === 1 ? tStr('её') : tStr('их')) + tStr(' в другую категорию'));
						defer.resolve({});
						return;
					}
					const pend = sd.pendingCatDelete;
					const ts = pend[cat.id];
					if (typeof ts === 'number' && nowTs - ts <= 60000) {
						// подтверждение — удаляем (по образцу прежнего deleteCategorySave)
						const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
						let cfg = {};
						try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
						let cfgChanged = false;
						Object.keys(cfg).forEach(function (k) {
							if (cfg[k] === cat.id) { cfg[k] = 'unsorted'; cfgChanged = true; }
							if (String(k).indexOf('prevcat_') === 0 && (cfg[k] === cat.id || cfg[k] === cat.label)) { delete cfg[k]; cfgChanged = true; }
						});
						if (cfgChanged) mirrorWrite(f, JSON.stringify(cfg, null, 2));
						if (sd.map) {
							Object.keys(sd.map).forEach(function (k) {
								if (sd.map[k] === cat.id) delete sd.map[k];
							});
						}
						(sd.stations || []).forEach(function (s) {
							if (s.category === cat.id) s.category = '';
						});
						delete pend[cat.id];
						sd.categories = sd.categories.filter(function (c) { return String(c.id) !== cat.id; });
						mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
						self.logger.info('[radio-for-me] категория удалена: ' + cat.label);
						self.toast('success', tStr('Категория «') + cat.label + tStr('» удалена. Откройте настройки плагина заново (F5)'));
						defer.resolve({});
						return;
					}
					// первая фаза: пометка (или обновление устаревшей пометки)
					pend[cat.id] = nowTs;
					mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
					self.toast('info', tStr('Категория «') + cat.label + tStr('» помечена к удалению. Нажмите «Сохранить» ещё раз в течение минуты для подтверждения'));
					defer.resolve({});
				} catch (e) {
					self.logger.error('[radio-for-me] categoryComboSave: ' + e.stack);
					self.toast('error', tStr('Ошибка удаления категории'));
					defer.resolve({});
				}
			}).fail(function () {
				self.toast('error', tStr('Не удалось получить список станций'));
				defer.resolve({});
			});
			return defer.promise;
		}

		// Переименование
		if (isQuarantine && name && name !== cat.label) {
			self.toast('error', tStr('Категорию ИЗОЛЯТОР переименовывать нельзя'));
			defer.resolve({});
			return defer.promise;
		}
		if (!name || name === cat.label) {
			if (confirmOn) {
				self.toast('info', tStr('Выключатель «Подтверждаю удаление» включён: выберите категорию и оставьте «Название» пустым, чтобы пометить её к удалению. Если удалять нечего — выключите выключатель'));
			} else {
				self.toast('info', tStr('Изменений нет. Новая категория — «➕ Новая категория» + имя; переименование — категория + новое имя; удаление — категория + пустое имя + «Подтверждаю удаление»'));
			}
			defer.resolve({});
			return defer.promise;
		}
		if (sd.categories.some(function (c) { return String(c.id) !== cat.id && c.label === name; })) {
			self.toast('error', tStr('Имя «') + name + tStr('» уже занято'));
			defer.resolve({});
			return defer.promise;
		}
		const oldLabel = cat.label;
		cat.label = name;
		delete sd.pendingCatDelete[cat.id];
		mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
		self.logger.info('[radio-for-me] категория переименована: ' + oldLabel + ' -> ' + name);
		self.toast('success', tStr('Категория «') + oldLabel + tStr('» переименована в «') + name + tStr('». Откройте настройки плагина заново (F5)'));
		defer.resolve({});
	} catch (e) {
		this.logger.error('[radio-for-me] categoryComboSave: ' + e.stack);
		this.toast('error', tStr('Ошибка сохранения категории'));
		defer.reject(e);
	}
	return defer.promise;
};

// Сохранение назначений категорий: payload вида {cat_<hash>: 'categoryId', ...}
RadioForMe.prototype.saveCategories = function (data) {
	const self = this;
	const defer = libQ.defer();

	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		let cfg = {};
		try {
			cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
		} catch (e) {}

		let applied = 0;
		let marked = 0;
		let unmarked = 0;
		// v1.6.4: метки «🗑 Удалить станцию» идут в stations.json (pendingDelete,
		// со временем первой пометки); в config.json они не попадают
		const sd = self.loadData();
		sd.pendingDelete = (sd.pendingDelete && typeof sd.pendingDelete === 'object') ? sd.pendingDelete : {};
		// v1.6.5: старые метки могли храниться под «голым» хэшем (без cat_) —
		// переводим их на полный ключ, чтобы совпадали с encodeId(uri)
		Object.keys(sd.pendingDelete).forEach(function (pk) {
			if (String(pk).indexOf('cat_') !== 0) {
				sd.pendingDelete['cat_' + pk] = sd.pendingDelete[pk];
				delete sd.pendingDelete[pk];
			}
		});
		const confirmOn = (data && data.rl_del_confirm !== undefined) ? !!self.plainValue(data.rl_del_confirm) : false;
		const nowTs = Date.now();
		const categoryId = function (v) {
			const s = String(v || '').trim();
			if (!s) return '';
			for (const c of (sd.categories || [])) {
				if (!c) continue;
				if (String(c.id) === s) return s;
				if (String(c.label) === s) return String(c.id);
			}
			return '';
		};
		Object.keys(data).forEach(function (k) {
			if (String(k).indexOf('cat_') !== 0) return;
			const enc = String(k); // v1.6.5: полный ключ «cat_<hash>» — совпадает с encodeId(uri)
			const val = String(self.plainValue(data[k]) || '').trim();
			const prevKey = 'prevcat_' + enc.slice(4);
			if (val === '__delete__') {
				if (typeof sd.pendingDelete[enc] !== 'number') sd.pendingDelete[enc] = nowTs;
				marked++;
				return;
			}
			if (val === 'quarantine' || val === QUARANTINE_CAT_ID || val === QUARANTINE_CAT) {
				const oldVal = String(cfg[enc] || '').trim();
				const oldIsQuarantine = (oldVal === 'quarantine' || oldVal === QUARANTINE_CAT_ID || oldVal === QUARANTINE_CAT);
				if (!oldIsQuarantine) {
					const prev = categoryId(oldVal);
					if (prev && prev !== QUARANTINE_CAT_ID) cfg[prevKey] = prev;
					else delete cfg[prevKey];
				}
			} else {
				delete cfg[prevKey];
			}
			if (sd.pendingDelete[enc]) { delete sd.pendingDelete[enc]; unmarked++; }
			cfg[k] = self.plainValue(data[k]);
			applied++;
		});
		if (marked || unmarked) {
			mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
		}

		mirrorWrite(f, JSON.stringify(cfg, null, 2));
		self.logger.info('[radio-for-me] сохранено назначений: ' + applied + ', помечено к удалению: ' + marked + ', снято меток: ' + unmarked + ', подтверждение: ' + (confirmOn ? 'вкл' : 'выкл'));
		if (confirmOn) {
			// v1.6.4: выключатель включён — работает подтверждение удаления
			const pend = sd.pendingDelete;
			const encs = Object.keys(pend);
			if (!encs.length) {
				self.toast('info', tStr('Выключатель «Подтверждаю удаление» включён, но помеченных станций нет — выключите его'));
			} else {
				const stale = encs.filter(function (e) {
					return typeof pend[e] !== 'number' || nowTs - pend[e] > 60000;
				});
				if (stale.length === encs.length) {
					// пометки старше минуты: перезапоминаем, удаление — на следующем нажатии
					encs.forEach(function (e) { pend[e] = nowTs; });
					mirrorWrite(STATIONS_FILE, JSON.stringify(sd, null, 2) + '\n');
					self.toast('info', tStr('Пометки сделаны больше минуты назад. Нажмите «Сохранить» ещё раз для подтверждения удаления'));
				} else {
					self.deleteMarkedSave({ encs: encs });
				}
			}
		} else if (marked) {
			self.toast('info', tStr('Категории сохранены. К удалению помечено: ') + marked + ' ' + self.stationWord(marked) + tStr(' — включите «Подтверждаю удаление» и нажмите «Сохранить»'));
		} else if (unmarked) {
			self.toast('success', tStr('Категории сохранены. Сняты пометки к удалению: ') + unmarked);
		} else {
			self.toast('success', tStr('Категории сохранены. Откройте настройки плагина заново, чтобы увидеть счётчики'));
		}
		defer.resolve({});
	} catch (e) {
		this.logger.error('[radio-for-me] saveCategories: ' + e.stack);
		this.toast('error', tStr('Не удалось сохранить категории'));
		defer.reject(e);
	}
	return defer.promise;
};

// ---------- Удаление станций ----------

// Полная зачистка следов станции по её uri: назначение категории в
// системном конфиге, запись в библиотеке, логотип, запись расширенных
// данных (резервы, история изолятора). Вызывается после штатного удаления
RadioForMe.prototype.purgeStationData = function (uris) {
	const self = this;
	const set = {};
	(Array.isArray(uris) ? uris : []).forEach(function (u) {
		const t = String(u).trim();
		if (t) set[t] = true;
	});
	if (!Object.keys(set).length) return;
	try {
		const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
		let cfgChanged = false;
		Object.keys(set).forEach(function (u) {
			const k = self.encodeId(u);
			if (cfg[k] !== undefined) { delete cfg[k]; cfgChanged = true; }
			if (cfg[self.prevCategoryKey(u)] !== undefined) { delete cfg[self.prevCategoryKey(u)]; cfgChanged = true; }
		});
		if (cfgChanged) mirrorWrite(f, JSON.stringify(cfg, null, 2));
	} catch (e) {
		self.logger.error('[radio-for-me] purgeStationData config: ' + e.message);
	}
	try {
		let lab = null;
		try { lab = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8')); } catch (e) {}
		if (lab && Array.isArray(lab.stations)) {
			const before = lab.stations.length;
			lab.stations = lab.stations.filter(function (s) {
				return !(s && s.uri && set[String(s.uri).trim()]);
			});
			if (lab.logos && typeof lab.logos === 'object') {
				Object.keys(set).forEach(function (u) {
					delete lab.logos[self.encodeId(u)];
				});
			}
			if (lab.stations.length !== before) {
				mirrorWrite(STATIONS_FILE, JSON.stringify(lab, null, 2) + '\n');
				self.logger.info('[radio-for-me] убрана запись станции из библиотеки');
			}
		}
	} catch (e) {
		self.logger.error('[radio-for-me] purgeStationData lab: ' + e.message);
	}
	try {
		let data = null;
		try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
		if (data && Array.isArray(data.stations)) {
			const before = data.stations.length;
			data.stations = data.stations.filter(function (s) {
				return !(s && s.uri && set[String(s.uri).trim()]);
			});
			if (data.stations.length !== before) {
				mirrorWrite(DATA_FILE, JSON.stringify(data, null, 2) + '\n');
				self.logger.info('[radio-for-me] убрана запись станции из расширенных данных');
			}
		}
	} catch (e) {
		self.logger.error('[radio-for-me] purgeStationData data: ' + e.message);
	}
};

// Удаление отмеченных станций (v1.6.4): вызывается из saveCategories,
// когда включён выключатель «Подтверждаю удаление» и пометки свежие.
// payload {encs: [код uri, ...]}. Удаление штатное: removeMyWebRadio +
// purgeStationData, метки после удаления снимаются.
RadioForMe.prototype.deleteMarkedSave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const want = {};
		let count = 0;
		if (payload && payload.encs && typeof payload.encs.forEach === 'function') {
			payload.encs.forEach(function (e) {
				const enc = String(e || '').trim();
				if (enc) { want[enc] = true; count++; }
			});
		}
		if (!count) { defer.resolve({}); return defer.promise; }
		self.getNativeStations().then(function (stations) {
			try {
				const targets = [];
				(stations || []).forEach(function (s) {
					if (!s) return;
					if (want[self.encodeId(s.uri)] || want[self.encodeId(s.uri).slice(4)]) targets.push(s); // v1.6.5
				});
				if (!targets.length) {
					// подчистка зависших меток: станция уже удалена вне настроек
					try {
						const sd2 = self.loadData();
						if (sd2.pendingDelete && typeof sd2.pendingDelete === 'object') {
							const live = {};
							(stations || []).forEach(function (s) { live[self.encodeId(s.uri)] = true; });
							let pruned = 0;
							Object.keys(sd2.pendingDelete).forEach(function (enc) {
								if (!live[enc] && !live['cat_' + enc]) { delete sd2.pendingDelete[enc]; pruned++; } // v1.6.5
							});
							if (pruned) mirrorWrite(STATIONS_FILE, JSON.stringify(sd2, null, 2) + '\n');
						}
					} catch (e) {}
					self.toast('info', 'Помеченные станции не найдены — метки сняты');
					defer.resolve({});
					return;
				}
				let i = 0;
				const next = function () {
					if (i >= targets.length) {
						try {
							const sd2 = self.loadData();
							if (sd2.pendingDelete && typeof sd2.pendingDelete === 'object') {
								sd2.pendingDelete = {};
								mirrorWrite(STATIONS_FILE, JSON.stringify(sd2, null, 2) + '\n');
							}
						} catch (e) {}
						self.toast('success', tStr('Удалено станций: ') + targets.length + tStr('. Выключите «Подтверждаю удаление» и переоткройте настройки (F5)'));
						defer.resolve({});
						return;
					}
					const st = targets[i++];
					let p = null;
					try {
						p = self.commandRouter.executeOnPlugin('music_service', 'webradio', 'removeMyWebRadio', { name: st.name });
					} catch (e) {
						self.logger.error('[radio-for-me] removeMyWebRadio: ' + e.message);
					}
					const doneOne = function () {
						try { self.purgeStationData([String(st.uri).trim()]); } catch (e) {
							self.logger.error('[radio-for-me] purgeStationData: ' + e.message);
						}
						self.logger.info('[radio-for-me] отмеченная станция удалена: ' + st.name);
						next();
					};
					if (p && typeof p.then === 'function') p.then(doneOne).fail(doneOne);
					else doneOne();
				};
				next();
			} catch (e) {
				self.logger.error('[radio-for-me] deleteMarkedSave: ' + e.stack);
				self.toast('error', tStr('Ошибка удаления отмеченных'));
				defer.resolve({});
			}
		}).fail(function () {
			defer.resolve({});
		});
	} catch (e) {
		self.logger.error('[radio-for-me] deleteMarkedSave: ' + e.stack);
		self.toast('error', tStr('Ошибка удаления отмеченных'));
		defer.reject(e);
	}
	return defer.promise;
};

// Автоподчистка хвостов: если станцию удалили в «Мои веб-радио», при
// следующем открытии дерева выметаются её следы — записи без живых uri,
// логотипы, назначения категорий. Изолированные станции не трогаются: их
// записи осознанно живут вне нативного списка (карантин импорта).
// Резервы живых станций защищены — uri из их списков alternates сохраняются.
// Очистка не чаще раза в минуту
RadioForMe.prototype.sweepOrphans = function (stations, force) {
	const self = this;
	// v2.0.39: подчистка сирот выполняется по кнопке проверки станций
	// (checkExisting), настройка «Автоочистка сирот» упразднена вместе
	// с секцией «Обслуживание списков»; возвращает число убранных записей.
	// v2.0.40: force — вызов от кнопки минует минутный троттлинг
	const now = Date.now();
	if (!force && self._lastSweep && now - self._lastSweep < 60000) return 0;
	if (!Array.isArray(stations) || !stations.length) {
		self.logger.warn('[radio-for-me] sweepOrphans: нативный список недоступен — подчистка пропущена');
		return 0;
	}
	self._lastSweep = now;
	let removedTotal = 0;
	try {
		const native = {};
		(Array.isArray(stations) ? stations : []).forEach(function (s) {
			if (s && s.uri) native[String(s.uri).trim()] = true;
		});
		let lab = null;
		let data = null;
		try { lab = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8')); } catch (e) {}
		try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch (e) {}
		if (!lab && !data) return;

		// uri, живущие как резервы живых станций: их трогать нельзя
		const reserved = {};
		((data && data.stations) || []).forEach(function (s) {
			if (s && s.uri && native[String(s.uri).trim()] && Array.isArray(s.alternates)) {
				s.alternates.forEach(function (a) {
					const t = String(a).trim();
					if (t) reserved[t] = true;
				});
			}
		});

		// библиотека: осиротевшие записи и их логотипы
		const removedLab = [];
		if (lab && Array.isArray(lab.stations)) {
			lab.stations = lab.stations.filter(function (s) {
				if (!s || !s.uri) return true;
				const u = String(s.uri).trim();
				if (s.offList) return true; // v1.5: сохранена при замене списка
				if (s.category === QUARANTINE_CAT_ID) return true; // v1.5: карантин живёт вне списка намеренно
				if (native[u] || reserved[u]) return true;
				removedLab.push(s);
				return false;
			});
			if (removedLab.length) {
				removedLab.forEach(function (s) {
					if (s.category === QUARANTINE_CAT_ID) self.logger.info('[radio-for-me] sweepOrphans: removed orphan ' + (s.name || s.uri));
				});
				if (lab.logos && typeof lab.logos === 'object') {
					removedLab.forEach(function (s) {
						delete lab.logos[self.encodeId(s.uri)];
					});
				}
				mirrorWrite(STATIONS_FILE, JSON.stringify(lab, null, 2) + '\n');
				removedTotal += removedLab.length;
				self.logger.info('[radio-for-me] автоподчистка: убрано записей из библиотеки: ' + removedLab.length);
			}
		}

		// системный конфиг: назначения осиротевших станций
		if (removedLab.length) {
			try {
				const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
				const cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}');
				removedLab.forEach(function (s) {
					delete cfg[self.encodeId(s.uri)];
				});
				mirrorWrite(f, JSON.stringify(cfg, null, 2));
			} catch (e) {}
		}

		// расширенные данные: убираем только записи, у которых мёртв и
		// первичный uri, и все резервы. Резервы живых станций не трогаем —
		// за их живость отвечает проверка станций
		if (data && Array.isArray(data.stations)) {
			const before = data.stations.length;
			data.stations = data.stations.filter(function (s) {
				if (!s || !s.uri) return true;
				const u = String(s.uri).trim();
				if (s.offList) return true; // v1.5: сохранена при замене списка
				if (s.category === QUARANTINE_CAT) return true; // v1.5: карантин не трогаем — как в комментарии
				if (native[u] || reserved[u]) return true;
				if (Array.isArray(s.alternates) && s.alternates.some(function (a) {
					return native[String(a).trim()] || reserved[String(a).trim()];
				})) return true;
				return false;
			});
			if (data.stations.length !== before) {
				removedTotal += before - data.stations.length;
				mirrorWrite(DATA_FILE, JSON.stringify(data, null, 2) + '\n');
				self.logger.info('[radio-for-me] автоподчистка: убрано записей из расширенных данных: ' + (before - data.stations.length));
			}
		}
	} catch (e) {
		self.logger.error('[radio-for-me] sweepOrphans: ' + e.message);
	}
	return removedTotal;
};






// v2.0.40: остатки автонастройки v1.7.x (CHK_DEFAULTS, readCheckCfg) вычищены

// v2.0.6: секция «Обновления» — проверка и установка обновления с GitHub.
// v2.0.65: обновление идёт через общий модуль plugin-update (raw GitHub + SHA),
// данные плагина не затрагиваются.
RadioForMe.prototype.fetchText = function (u, cb, depth) {
	const self = this;
	let settled = false;
	const done = function (err, txt) { if (!settled) { settled = true; cb(err, txt); } };
	try {
		const mod = /^https:/i.test(u) ? https : http;
		const req = mod.get(u, { timeout: 10000, headers: { 'User-Agent': 'VolumioRadio/1.0' } }, function (res) {
			const code = res.statusCode || 0;
			if ((code === 301 || code === 302 || code === 307 || code === 308) && res.headers.location && (depth || 0) < 3) {
				res.resume();
				return self.fetchText(url.resolve(u, res.headers.location), cb, (depth || 0) + 1);
			}
			let buf = '';
			res.setEncoding('utf8');
			res.on('data', function (c) { buf += c; if (buf.length > 262144) req.destroy(); });
			res.on('end', function () { if (code >= 200 && code < 300) done(null, buf); else done(new Error('HTTP ' + code)); });
			res.on('error', function () { done(new Error('read')); });
		});
		req.on('timeout', function () { req.destroy(); done(new Error('timeout')); });
		req.on('error', function (e) { done(e); });
	} catch (e) {
		done(e);
	}
};

RadioForMe.prototype.saveUpdInfo = function (info) {
	try {
		const f = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
		cfg.upd_github = info;
		mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
	} catch (e) {}
};

// Проверка обновлений: версия и дата релиза — из package.json монорепозитория
RadioForMe.prototype.checkUpdates = function () {
	const self = this;
	const pulse = self._startToastProgress('Проверяю обновления…');
	pulse.start();
	try {
		self._updater.checkForUpdate(function (err, info) {
			pulse.stop();
			if (err) {
				self.logger.warn('[radio-for-me] проверка обновлений не удалась: ' + (err.message || err));
				self.toast('info', tStr('Обновления проверить не удалось: GitHub недоступен'));
				return;
			}
			const gv = 'v' + String(info.remoteVersion || '0.0.0').replace(/^v/i, '');
			const gd = info.releaseDate ? tStr(' от ') + String(info.releaseDate).split('-').reverse().join('.') : '';
			const cmp = PluginUpdater.compareVersions(gv, PLUGIN_VERSION);
			if (cmp > 0) {
				self.toast('info', tStr('Доступно обновление: локально ') + PLUGIN_VERSION + tStr(' — на GitHub ') + gv + gd + tStr('. Нажмите «Обновить» в секции «Обновления»'));
			} else if (cmp === 0) {
				self.toast('success', tStr('Обновлений нет: локально ') + PLUGIN_VERSION + tStr(' — на GitHub ') + gv + gd);
			} else {
				self.toast('info', tStr('На GitHub ') + gv + gd + tStr(', а локально ') + PLUGIN_VERSION + tStr(' — установленная новее, обновление не требуется'));
			}
			self.saveUpdInfo({ version: gv, date: info.releaseDate || '', ts: Date.now() });
		});
	} catch (e) {
		pulse.stop();
		throw e;
	}
};

// Обновление из GitHub без .git: дерево файлов из API, raw-скачивание,
// SHA-1, проверка JS/JSON и откат — общий модуль plugins/plugin-update.
RadioForMe.prototype.updateNow = function () {
	const self = this;
	const pulse = self._startToastProgress('Обновляю плагин…');
	pulse.start();
	try {
		self._updater.update(function (err, result) {
			pulse.stop();
			if (err) {
				self.logger.error('[radio-for-me] обновление не удалось: ' + (err.message || err));
				self.toast('error', tStr('Обновление не удалось: файлы кода не заменились. Попробуйте обновить через SSH (см. README)'));
				return;
			}
			if (!result.updated) {
				self.toast('success', tStr('Все файлы актуальны: установлена ') + PLUGIN_VERSION);
				return;
			}
			const nv = 'v' + String(result.version || '0.0.0').replace(/^v/i, '');
			self.toast('success', tStr('Обновлено до ') + nv + tStr('. Volumio перезапустится автоматически через несколько секунд'));
			self.logger.info('[radio-for-me] обновление с GitHub применено: ' + nv + ' (файлов: ' + result.written + ')');
		});
	} catch (e) {
		pulse.stop();
		throw e;
	}
};


// Кэш uri станций: не читаем список на каждый pushState
RadioForMe.prototype.stationUriSet = function (cb) {
	const self = this;
	if (self._uriCache && self._uriCacheTs && Date.now() - self._uriCacheTs < 30000) return cb(self._uriCache);
	self.getNativeStations().then(function (st) {
		const set = {};
		st.forEach(function (s) { if (s && s.uri) set[String(s.uri).trim()] = true; });
		self._uriCache = set;
		self._uriCacheTs = Date.now();
		cb(set);
	}).fail(function () { cb({}); });
};

// Слежение за плеером: socket.io на localhost:3000
RadioForMe.prototype.initPlayWatch = function () {
	const self = this;
	if (self._sock) return;
	try {
		let ioMod = null;
		try { ioMod = require('/volumio/node_modules/socket.io-client'); }
		catch (e1) { try { ioMod = require('socket.io-client'); } catch (e2) {} }
		if (!ioMod) {
			self.logger.warn('[radio-for-me] socket.io-client недоступен — штрафы при включении отключены');
			return;
		}
		self._stateHandler = function (state) { self.onPlayerState(state); };
		self._sock = ioMod.connect('http://localhost:3000');
		self._sock.on('pushState', self._stateHandler);
		self.logger.info('[radio-for-me] playWatch: слежу за состоянием плеера');
	} catch (e) {
		self.logger.error('[radio-for-me] initPlayWatch: ' + e.message);
	}
};

// Обработка pushState: любое начало воспроизведения снимает висящую попытку —
// пользователь переключился, а не станция умерла. Неиграющее состояние станции
// запускает таймер: если музыка так и не началась, попытка фиксируется тихо.
// Штраф — только при повторной неудаче той же станции в пределах окна повтора
RadioForMe.prototype.onPlayerState = function (state) {
	const self = this;
	const uri = String((state && state.uri) || '').trim();
	const status = String((state && state.status) || '');
	self._lastPushTs = Date.now();
	self._lastStatus = status;
	self._lastStateUri = uri;
	if (status === 'play' && uri) {
		self._lastPlayed = { uri: uri, ts: Date.now() };
		self.onPlaySuccess(uri);
	}
};

// Станция заиграла: снимаем штрафы и след неудачи, выводим из ИЗОЛЯТОРА
RadioForMe.prototype.onPlaySuccess = function (uri) {
	const self = this;
	self.stationUriSet(function (set) {
		if (!set[uri]) return;
		try {
			const data = readDataFile();
			// v2.0.48: запись ищем ВНУТРИ data — findRecordByUri перечитывает файл
			// и возвращает объект-сироту, чьи правки writeDataFile(data) не сохраняет
			const rec = ensureStationRec(data, uri, uri);
			if (!rec) return;
			let changed = 0;
			let revived = false;
			if (rec.strikes) { delete rec.strikes; changed++; }
			if (rec.failTs) { delete rec.failTs; changed++; }
			if (restoreRecCategory(rec, data)) { revived = true; changed++; }
			if (changed) {
				writeDataFile(data);
				syncLabor(data);
				if (revived) self.toast('success', 'Станция заиграла — выведена из ИЗОЛЯТОРА в прежнюю категорию');
			}
			try {
				const cfgRevived = self.reviveConfigCategories([uri, rec.uri].concat(Array.isArray(rec.alternates) ? rec.alternates : []));
				if (cfgRevived) self.logger.info('[radio-for-me] снят ручной ИЗОЛЯТОР в config после запуска станции: ' + cfgRevived);
			} catch (eCfg) {}
		} catch (e) {}
	});
};

// v2.0.18: перехват на самой машине состояний — настоящий адресат добавлений
// в очередь (живой журнал тапа: CoreStateMachine::addQueueItems, следом
// «Adding Item to queue: http://…»). Обёртка на commandRouter.addQueueItems
// реальных тапов не видит: ядро зовёт stateMachine напрямую. Если stateMachine
// ещё не создан в момент загрузки плагина — попытка каждые 500 мс до 2 минут
RadioForMe.prototype.installStateMachineHook = function () {
	const self = this;
	const cr = this.commandRouter;
	const ATTEMPTS = 240; // 240 × 500 мс = 2 минуты
	let n = 0;
	const tryWrap = function () {
		try {
			const sm = cr && cr.stateMachine;
			if (!sm) { if (++n < ATTEMPTS) setTimeout(tryWrap, 500); return; }
			if (sm.__rfmTapPatched) return;
			sm.__rfmTapPatched = true;
			const wrapSm = function (name) {
				try {
					let owner = sm;
					let desc = Object.getOwnPropertyDescriptor(sm, name);
					if (!desc) {
						owner = Object.getPrototypeOf(sm);
						if (!owner) return;
						desc = Object.getOwnPropertyDescriptor(owner, name);
					}
					if (!desc || typeof desc.value !== 'function') return;
					if (desc.value.__rfmTap) return;
					const orig = desc.value;
					const fn = function () {
						const args = Array.prototype.slice.call(arguments);
						try { self.tapFilterReplaceItems(args[0], 'sm.' + name); } catch (e) {
							self.logger.error('[radio-for-me] tap(sm.' + name + '): ' + (e && e.message ? e.message : e));
						}
						return orig.apply(this, args);
					};
					fn.__rfmTap = true;
					try { Object.defineProperty(owner, name, { value: fn, writable: true, configurable: true }); }
					catch (e1) {}
					self.logger.info('[radio-for-me] play-перехват установлен: sm/' + name);
				} catch (e) {}
			};
			wrapSm('addQueueItems');
			wrapSm('clearAddPlayItems');
		} catch (e) {}
	};
	tryWrap();
};

// v2.0.11: тап-переключение по перехвату воспроизведения.
// Каждый тап по PLAY (и по любому пункту наших списков) проходит через
// commandRouter.play — обёртка видит адрес и решает:
//   • тап по УЖЕ играющей станции — сдвиг указателя потока по кругу
//     (основной → резерв 1 → … → снова основной), тост и запись в журнал;
//   • тап по станции, когда играет другая или тишина — играет последний
//     выбранный поток этой станции (сессионная память указателей);
//   • станций без резервов тап не касается (цифра остаётся «1»).
// Перехват прозрачен: всё, что не распознано как тап-переключение, идёт в
// штатный вызов без изменений; любая ошибка в логике — штатное поведение
RadioForMe.prototype.installPlayInterceptor = function () {
	const self = this;
	const cr = this.commandRouter;
	try {
		// v2.0.53: graceful — без commandRouter плагин продолжает работать без тап-логики
		if (!cr) { self.logger.warn('[radio-for-me] commandRouter недоступен — перехват воспроизведения не установлен (graceful)'); return; }
		if (cr.__rfmTapPatched) return;
		cr.__rfmTapPatched = true;
		// v2.0.18: машина состояний — настоящий адресат добавлений в очередь
		self.installStateMachineHook();
		// v2.0.15: перехват вешаем и на экземпляр, и на прототип класса
		// commandRouter (ядро может вызывать метод через другой экземпляр).
		// Кандидаты ищутся по подстрокам play/replace без учёта регистра,
		// класс дополнительно достаётся из require.cache. Диагностика (diag)
		// печатает всё, что доступно, — тихих путей больше нет
		const proto = Object.getPrototypeOf(cr) || {};
		const isReplaceName = function (n) {
			if (/replace/i.test(n) && /play/i.test(n)) return true;
			// v2.0.16: методы построения очереди — точка подмены адреса до
			// того, как uri уйдёт в MPD (потом менять поздно)
			return n === 'addQueueItems' || n === 'pushQueueItems' || n === 'clearAddPlayItems';
		};
		const isPlayName = function (n) { return n === 'play' || n === 'playerPlay' || n === 'volumioPlay'; };
		const names = [];
		const scan = function (obj) {
			try {
				Object.getOwnPropertyNames(obj).forEach(function (n) {
					if (typeof obj[n] === 'function' && (isReplaceName(n) || isPlayName(n)) && names.indexOf(n) === -1) names.push(n);
				});
			} catch (e) {}
		};
		scan(cr); scan(proto);
		// v2.0.16: очередь — тоже цель перехвата: внутренние вызовы ядра
		// (this.addQueueItems / playQueue.addQueueItems) идут динамически
		try {
			const pq = cr.stateMachine && cr.stateMachine.playQueue;
			if (pq) { scan(Object.getPrototypeOf(pq) || {}); self._rfmPQ = pq; }
		} catch (e) {}
		// класс commandRouter — по require.cache: экземпляр у ядра может быть
		// другим, а прототип у класса общий
		// v2.0.53: прямой require ядра — только если файл существует и экспортирует
		// класс; при любом расхождении — graceful: перехват продолжает работу по
		// экземпляру и прототипу (см. require.cache ниже), плагин не падает
		let crClass = null;
		try {
			const crFile = '/volumio/app/commandRouter.js';
			if (fs.existsSync(crFile)) {
				const m = require(crFile);
				if (m && m.prototype) crClass = m;
			} else {
				self.logger.warn('[radio-for-me] /volumio/app/commandRouter.js не найден — класс ядра пропущен, перехват по экземпляру/прототипу (graceful)');
			}
		} catch (e) {}
		if (!crClass) {
			try {
				Object.keys(require.cache).some(function (k) {
					const ex = require.cache[k] && require.cache[k].exports;
					if (ex && ex.prototype && typeof ex.prototype.volumioReplaceandPlayItems === 'function') { crClass = ex; return true; }
					return false;
				});
			} catch (e) {}
		}
		if (crClass) {
			try {
				Object.getOwnPropertyNames(crClass.prototype).forEach(function (n) {
					if (typeof crClass.prototype[n] === 'function' && (isReplaceName(n) || isPlayName(n)) && names.indexOf(n) === -1) names.push(n);
				});
			} catch (e) {}
		}
		// диагностика: что реально доступно на экземпляре, прототипе и классе
		setTimeout(function () {
			try {
				const cName = (cr && cr.constructor && cr.constructor.name) || '?';
				const cls = crClass ? (crClass.name || 'anon') : 'не найден';
				self.logger.info('[radio-for-me] diag: commandRouter=' + cName +
					'; класс=' + cls +
					'; replace-методы=[' + names.filter(isReplaceName).join(', ') + ']' +
					'; typeof: play=' + (typeof cr.play) +
					', playerPlay=' + (typeof cr.playerPlay) +
					', volumioReplaceandPlayItems=' + (typeof cr.volumioReplaceandPlayItems) +
					' (прототип: ' + (typeof proto.volumioReplaceandPlayItems) + ')' +
					' (класс: ' + (crClass ? typeof crClass.prototype.volumioReplaceandPlayItems : '-') + ')');
			} catch (e) {}
		}, 3000);
		const wrapped = [];
		const pending = names.slice();
		const wrapOn = function (obj, name, tag, isReplace) {
			try {
				obj.__rfmTapNames = obj.__rfmTapNames || {};
				if (obj.__rfmTapNames[name]) return true;
				const desc = Object.getOwnPropertyDescriptor(obj, name);
				if (!desc || typeof desc.value !== 'function') return false;
				if (desc.value.__rfmTap) { obj.__rfmTapNames[name] = true; return true; }
				const orig = desc.value;
				const fn = function () {
					const args = Array.prototype.slice.call(arguments);
					try {
						if (isReplace) {
							self.tapFilterReplaceItems(args[0], name);
						} else {
							const d = self.tapFilterPlay(args[0]);
							if (d && d.__rfmSkip) return libQ.resolve();
							if (d !== undefined) args[0] = d;
						}
					} catch (e) {
						self.logger.error('[radio-for-me] tap(' + name + '): ' + (e && e.message ? e.message : e));
					}
					return orig.apply(this, args);
				};
				fn.__rfmTap = true;
				obj.__rfmTapNames[name] = true;
				Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true, enumerable: desc.enumerable });
				wrapped.push(tag + '/' + name);
				return true;
			} catch (e) { return false; }
		};
		const wrapMethod = function (name) {
			const isReplace = isReplaceName(name);
			if (Object.prototype.hasOwnProperty.call(cr, name)) return wrapOn(cr, name, 'own', isReplace);
			if (Object.prototype.hasOwnProperty.call(proto, name)) return wrapOn(proto, name, 'proto', isReplace);
			if (crClass && Object.prototype.hasOwnProperty.call(crClass.prototype, name)) return wrapOn(crClass.prototype, name, 'class', isReplace);
			// v2.0.16: нижний уровень — очередь воспроизведения
			try {
				const pq = self._rfmPQ || (cr.stateMachine && cr.stateMachine.playQueue);
				if (pq) {
					if (Object.prototype.hasOwnProperty.call(pq, name)) return wrapOn(pq, name, 'queue', isReplace);
					const pqp = Object.getPrototypeOf(pq) || {};
					if (Object.prototype.hasOwnProperty.call(pqp, name)) return wrapOn(pqp, name, 'queueProto', isReplace);
				}
			} catch (e) {}
			return false;
		};
		const tick = function () {
			const still = [];
			for (let i = 0; i < pending.length; i++) { if (!wrapMethod(pending[i])) still.push(pending[i]); }
			pending.length = 0;
			for (let j = 0; j < still.length; j++) pending.push(still[j]);
			return pending.length === 0;
		};
		if (tick()) {
			self.logger.info('[radio-for-me] play-перехват установлен: ' + wrapped.join(', '));
		} else {
			let rTry = 0;
			const rTimer = setInterval(function () {
				rTry++;
				if (tick() || rTry > 240) {
					clearInterval(rTimer);
					if (pending.length) self.logger.warn('[radio-for-me] перехват не встал за 2 минуты — не найдены: ' + pending.join(', ') + ' (см. diag выше)');
					else self.logger.info('[radio-for-me] play-перехват установлен: ' + wrapped.join(', '));
				}
			}, 500);
		}
	} catch (e) {
		self.logger.error('[radio-for-me] installPlayInterceptor: ' + e.message);
	}
};


// Указатель потока станции (сессионный): основной адрес → текущий адрес
RadioForMe.prototype.tapPointer = function (primaryUri) {
	this._tapPointers = this._tapPointers || {};
	return this._tapPointers[String(primaryUri).trim()];
};

// Цепочка потоков записи: основной + резервы (без повторов).
// v2.0.40: карантинные потоки (deadStreams записи) тап молча обходит;
// если в карантине вся цепочка — играем как есть
RadioForMe.prototype.tapChain = function (rec) {
	const chain = [String(rec.uri).trim()];
	if (Array.isArray(rec.alternates)) {
		for (const a of rec.alternates) {
			const t = String(a).trim();
			if (t && chain.indexOf(t) === -1) chain.push(t);
		}
	}
	const dead = (rec && rec.deadStreams && typeof rec.deadStreams === 'object') ? rec.deadStreams : {};
	const live = chain.filter(function (u) { return !dead[u]; });
	return (live.length > 0 && live.length < chain.length) ? live : chain;
};

// Фильтр воспроизведения: решает, что играть вместо запрошенного адреса
RadioForMe.prototype.tapFilterPlay = function (data) {
	const self = this;
	// v2.0.16: вход логируется всегда — volumioPlay вызывается индексом (числом)
	self.logger.debug('[radio-for-me] play-вход(play): тип=' + typeof data +
		(data && typeof data === 'object' ? ' uri=' + String(data.uri || '').slice(0, 120) : ''));
	if (!data || typeof data !== 'object') return data;
	if (self._switchBusy) return data; // своя собственная подача — без логики
	const uri = String(data.uri || '').trim();
	if (!uri) return data;
	// v2.0.12: фильтр по service снят — тап из решётки приходит со своим
	// значением service (mywebradio и т.п.); принадлежность станции
	// надёжно определяется адресом через findRecordByUri
	if (uri.indexOf('http') !== 0) return data;
	self.logger.debug('[radio-for-me] play-вход: service=' + String(data.service || '') + ' uri=' + uri.slice(0, 120));

	const rec = findRecordByUri(uri);
	if (!rec) {
		self.logger.debug('[radio-for-me] tap-пропуск: запись не найдена');
		return data; // не наша станция — пропускаем как есть
	}
	const chain = self.tapChain(rec);
	const primary = String(rec.uri).trim();
	const playingUri = String(self._lastStateUri || '').trim();
	const playing = (self._lastStatus === 'play' && playingUri);
	const recOfPlaying = playing ? (findRecordByUri(playingUri) || null) : null;
	// v2.0.19: записи сравниваем по первичному адресу — findRecordByUri каждый
	// раз парсит файл и возвращает новый объект, сравнение ссылок всегда ложно
	const sameStation = playing && (playingUri === uri ||
		(recOfPlaying && String(recOfPlaying.uri || '').trim() === primary));
	let cur = self.tapPointer(primary) || primary;

	if (sameStation) {
		// Повторный тап по играющей станции: следующий поток цепочки
		if (chain.length < 2) {
			self.logger.info('[radio-for-me] тап: резервов нет — ' + (rec.name || uri));
			self.toast('info', tStr('Резервов нет: ') + (rec.name || uri));
			return data;
		}
		if (self._tapBusy) {
			self.logger.info('[radio-for-me] тап-пропуск: замок тапа (400 мс)');
			return data;
		}
		self._tapBusy = true;
		setTimeout(function () { self._tapBusy = false; }, 400);
		let idx = chain.indexOf(cur);
		if (idx === -1) idx = 0;
		const target = chain[(idx + 1) % chain.length];
		self._tapPointers = self._tapPointers || {};
		self._tapPointers[primary] = target;
		const label = rec.name || uri;
		const isBack = target === chain[0];
		self.playUriWithRetry(target, label, function (ok) {
			if (ok) {
				self.logger.info('[radio-for-me] тап-переключение: ' + label + ' → ' + target);
				self.toast('success', tStr(isBack ? 'Возврат на основной поток: ' : 'Переключено на резерв: ') + target);
			} else {
				self.logger.warn('[radio-for-me] тап-переключение не подтвердилось: ' + target);
			}
		});
		return { __rfmSkip: true };
	}

	// Неиграющая станция (или играющая другая): подставляем последний выбор
	self._tapPointers = self._tapPointers || {};
	// v2.0.38: плеер стоит — тап двигает круг вперёд: каждый тап даёт следующий
	// поток цепочки, застрять на мёртвом адресе невозможно. Проверок и тостов нет
	if (self._lastStatus === 'stop' && self.tapPointer(primary)) {
		let idx = chain.indexOf(cur);
		if (idx === -1) idx = 0;
		cur = chain[(idx + 1) % chain.length];
		self.logger.info('[radio-for-me] тап: плеер не играет — следующий поток: ' + cur);
	}
	if (cur !== uri) {
		data = Object.assign({}, data, { uri: cur });
		self.logger.info('[radio-for-me] тап: играем последний выбор — ' + (rec.name || uri) + ' → ' + cur);
	}
	self._tapPointers[primary] = cur;
	return data;
};

// v2.0.13: тап из решётки проходит через volumioReplaceandPlayItems.
// Данные могут прийти как объект-элемент, массив элементов или {list: [...]}.
// Для каждой станции из нашего хранилища подменяем адрес той же логикой,
// что и в tapFilterPlay, и делаем это мутированием — ядро само очистит
// очередь и сыграет нужный поток (никакой второй подачи)
RadioForMe.prototype.tapFilterReplaceItems = function (data, name) {
	const self = this;
	// v2.0.17: тап-логика живёт только на addQueueItems — в его аргументе
	// уже готовый uri из решётки (живой журнал: «Adding Item to queue: http://…»).
	// clearAddPlayItems и pushQueueItems — только наблюдение: их вызовы приходят
	// с пустым объектом и раньше съедали дебаунс, пропуская настоящий вызов
	const isQueue = name === 'addQueueItems' || name === 'sm.addQueueItems'; // v2.0.18: и на машине состояний
	if (!isQueue) {
		self.logger.debug('[radio-for-me] play-вход(' + (name || '?') + '): наблюдение — обработка только на addQueueItems');
		return;
	}
	if (!data) return;
	if (self._switchBusy) return; // своя собственная подача — не мешаем
	const nowTap = Date.now();
	if (self._tapDebounce && nowTap - self._tapDebounce < 250) return; // один тап — одна обработка
	self._tapDebounce = nowTap;
	const items = [];
	if (Array.isArray(data)) { for (const it of data) if (it && typeof it === 'object') items.push(it); }
	else if (Array.isArray(data.list)) { for (const it of data.list) if (it && typeof it === 'object') items.push(it); }
	else if (Array.isArray(data.items)) { for (const it of data.items) if (it && typeof it === 'object') items.push(it); }
	else if (typeof data === 'object') items.push(data);
	if (!items.length) return;
	for (const it of items) {
		const uri = String(it.uri || '').trim();
		// v2.0.16: вход логируется всегда — раньше строка стояла после фильтра
		// http, и тихий пропуск выглядел как «обёртку не вызвали»
		self.logger.debug('[radio-for-me] play-вход(addQueueItems): service=' + String(it.service || '') + ' uri=' + (uri ? uri.slice(0, 120) : '<пусто>'));
		if (!uri) {
			// v2.0.17: предпросмотр аргумента — если uri снова пуст, увидим
			// реальную форму данных (ключи и начало JSON) без догадок
			try {
				const ks = Object.keys(it).slice(0, 10).join(',');
				self.logger.debug('[radio-for-me] play-вход: пустой uri, ключи=' + (ks || '<нет>') + ' arg=' + JSON.stringify(it).slice(0, 200));
			} catch (e) {}
			continue;
		}
		if (uri.indexOf('http') !== 0) continue;
		const rec = findRecordByUri(uri);
		if (!rec) continue;
		const chain = self.tapChain(rec);
		const primary = String(rec.uri).trim();
		const playingUri = String(self._lastStateUri || '').trim();
		const playing = (self._lastStatus === 'play' && playingUri);
		const recOfPlaying = playing ? (findRecordByUri(playingUri) || null) : null;
		// v2.0.19: записи сравниваем по первичному адресу — findRecordByUri каждый
		// раз парсит файл и возвращает новый объект, сравнение ссылок всегда ложно
		const sameStation = playing && (playingUri === uri ||
			(recOfPlaying && String(recOfPlaying.uri || '').trim() === primary));
		let cur = self.tapPointer(primary) || primary;
		self._tapPointers = self._tapPointers || {};
		if (sameStation) {
			if (chain.length < 2) {
				// v2.0.39: тост вместо молчаливой строки в журнале
				self.logger.info('[radio-for-me] тап: резервов нет — ' + (rec.name || uri));
				self.toast('info', tStr('Резервов нет: ') + (rec.name || uri));
				continue;
			}
			if (self._tapBusy) {
				self.logger.info('[radio-for-me] тап-пропуск: замок тапа (400 мс)');
				continue;
			}
			self._tapBusy = true;
			setTimeout(function () { self._tapBusy = false; }, 400);
			let idx = chain.indexOf(cur);
			if (idx === -1) idx = 0;
			const target = chain[(idx + 1) % chain.length];
			self._tapPointers[primary] = target;
			it.uri = target;
			const label = rec.name || uri;
			const isBack = target === chain[0];
			self.logger.info('[radio-for-me] тап-переключение: ' + label + ' → ' + target);
			self.toast('success', tStr(isBack ? 'Возврат на основной поток: ' : 'Переключено на резерв: ') + target);
		} else {
			// Неиграющая станция: играет последний выбранный поток (сессия)
			// v2.0.19: диагностика — почему ветка сработала (статус/uri играющего)
			self.logger.info('[radio-for-me] тап: не та станция — статус=' + self._lastStatus + ' играет=' + (playingUri || '<пусто>'));
			// v2.0.38: плеер стоит — тап двигает круг вперёд (без проверок и тостов)
			if (self._lastStatus === 'stop' && self.tapPointer(primary)) {
				let idx = chain.indexOf(cur);
				if (idx === -1) idx = 0;
				cur = chain[(idx + 1) % chain.length];
				self.logger.info('[radio-for-me] тап: плеер не играет — следующий поток: ' + cur);
			}
			if (cur !== uri) {
				it.uri = cur;
				self.logger.info('[radio-for-me] тап: играем последний выбор — ' + (rec.name || uri) + ' → ' + cur);
			}
			self._tapPointers[primary] = cur;
		}
	}
};

// v2.0.10: подача воспроизведения на заданный адрес с контролем по pushState:
// если за 3,5 секунды адрес не сменился — повторная подача другим путём (socket)
RadioForMe.prototype.playUriWithRetry = function (uri, label, cb) {
	const self = this;
	let done = false;
	let i = 0;
	self._switchBusy = true; // пока идёт переключение — обёртка тапа пропускает всё как есть
	const finish = function (ok) {
		if (done) return;
		done = true;
		self._switchBusy = false;
		cb(ok);
	};
	const attempt = function () {
		const at = i++;
		try {
			if (at > 0 && self._sock) {
				self._sock.emit('play', { uri: uri, title: label, service: 'webradio' });
			} else {
				// v2.0.12: первая подача — через реальный путь воспроизведения
				const d = { uri: uri, service: 'webradio', title: label };
				if (typeof self.commandRouter.playerPlay === 'function') self.commandRouter.playerPlay(d);
				else self.commandRouter.play(d);
			}
		} catch (e) {
			self.logger.error('[radio-for-me] play: ' + e.message);
		}
		setTimeout(function () {
			if (done) return;
			if (self._lastStateUri === uri) { finish(true); return; }
			if (at < 1) attempt();
			else finish(false);
		}, 3500);
	};
	attempt();
};

// Сохранение секции «Автопроверка станций»
RadioForMe.prototype.autoCheckSave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
		let cfg = {};
		try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
		if (payload.chk_orphans !== undefined) cfg.chk_orphans = !!self.plainValue(payload.chk_orphans);
		mirrorWrite(f, JSON.stringify(cfg, null, 2));
		self._chkCacheTs = 0;
		self.toast('success', tStr('Настройки сохранены. Откройте настройки заново (F5)'));
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] autoCheckSave: ' + e.stack);
		self.toast('error', tStr('Ошибка сохранения настроек'));
		defer.reject(e);
	}
	return defer.promise;
};

// ---------- Обзор ----------

RadioForMe.prototype.defineBrowseSources = function () {
	return {
		name: tStr('Мои радио'),
		uri: ROOT,
		plugin_type: 'music_service',
		plugin_name: 'radio-for-me',
		albumart: '/albumart?sourceicon=music_service/radio-for-me/images/albumart.png'
	};
};

RadioForMe.prototype.handleBrowseUri = function (curUri) {
	if (curUri === ROOT) return this.listRoot();
	if (curUri && curUri.indexOf(ROOT + '/category/') === 0) return this.listCategory(curUri);
	return libQ.reject(new Error('[radio-for-me] unsupported uri: ' + curUri));
};

// Единый источник правды — нативное хранилище «Мои веб-радио»
// Строгий вариант: ошибка нативного API не превращается в пустой список.
// Нужен там, где пустой ответ означает разрешение перезаписать список
// (migrateSeed), чтобы временный сбой не затёр «Мои веб-радио».
RadioForMe.prototype.getNativeStationsStrict = function () {
	const self = this;
	const defer = libQ.defer();
	try {
		const p = self.commandRouter.playListManager.getMyWebRadioContent();
		if (!p || typeof p.then !== 'function') {
			defer.reject(new Error('getMyWebRadioContent did not return a promise'));
			return defer.promise;
		}
		p.then(function (data) {
			if (!Array.isArray(data)) {
				defer.reject(new Error('getMyWebRadioContent returned a non-array'));
				return;
			}
			try { tStr.learnKnownNames(data); } catch (e) {}
			defer.resolve(data);
		}).fail(function (e) {
			self.logger.error('[radio-for-me] getMyWebRadioContent: ' + e);
			defer.reject(e);
		});
	} catch (e) {
		try { self.logger.error('[radio-for-me] getMyWebRadioContent: ' + e.message); } catch (e2) {}
		defer.reject(e);
	}
	return defer.promise;
};

// Обычный вариант для интерфейса: при сбое API показываем пустой список,
// но migrateSeed использует строгий вариант и не перезаписывает данные.
RadioForMe.prototype.getNativeStations = function () {
	const self = this;
	const defer = libQ.defer();
	self.getNativeStationsStrict().then(function (data) {
		defer.resolve(data);
	}).fail(function () {
		defer.resolve([]);
	});
	return defer.promise;
};

// Приоритет: ИЗОЛЯТОР из stations.json перекрывает ручное назначение из конфига
// (станция в карантине должна быть видна в ИЗОЛЯТОРе, даже если у неё есть cat_-ключ),
// затем — выбор из настроек (config.json), затем stations.json
RadioForMe.prototype.categoryOf = function (uri, data) {
	// v2.0.48: адрес из нативного списка может быть резервом (после
	// переключения на запасной поток) — резолвим к первичной записи
	let st = (data.stations || []).filter(function (s) { return s.uri === uri; })[0];
	if (!st) {
		const want = String(uri).trim();
		for (const r of (data.stations || [])) {
			if (r && Array.isArray(r.alternates) && r.alternates.some(function (a) { return String(a).trim() === want; })) { st = r; break; }
		}
		if (st) uri = st.uri;
	}
	if (st && st.category === 'quarantine') return 'quarantine';

	const cfg = this.readConfig();
	const v = cfg[this.encodeId(uri)];
	if (v !== undefined && v !== null && v !== '') {
		return v === 'unsorted' ? '' : v;
	}

	if (data.map && data.map[uri]) return data.map[uri];
	if (st && st.category) return st.category;
	return '';
};

// v2.0.5: снимок нативного списка — копия файла «Мои веб-радио» в папке плагина;
// пишется после каждого изменения списка, читается при самозасеве
// v2.0.51: восстановление данных из зеркала /data/rfm-mirror
RadioForMe.prototype.restoreMirror = function () {
	const defer = libQ.defer();
	try {
		if (!fs.existsSync(MIRROR_DIR)) {
			this.commandRouter.pushToastMessage('error', tStr('Восстановление из зеркала'),
				tStr('Зеркало пусто — данных для восстановления нет'), null, 86400000);
			defer.resolve();
			return defer.promise;
		}
		let n = 0;
		for (const f of MIRROR_FILES) {
			const src = path.join(MIRROR_DIR, f);
			if (!fs.existsSync(src)) continue;
			const dst = (f === 'config.json') ? this.activeConfigPath() : path.join(__dirname, f);
			try {
				if (fs.existsSync(dst)) fs.writeFileSync(dst + '.bak', fs.readFileSync(dst));
			} catch (e) {}
			fs.copyFileSync(src, dst);
			if (f === 'config.json') {
				try {
					this.config = JSON.parse(fs.readFileSync(dst, 'utf8') || '{}');
					this.applyLanguage();
				} catch (e) {}
			}
			if (f === 'native-my-web-radio.json') {
				try {
					if (fs.existsSync(FAVOURITES_FILE)) fs.writeFileSync(FAVOURITES_FILE + '.bak', fs.readFileSync(FAVOURITES_FILE));
					fs.mkdirSync(path.dirname(FAVOURITES_FILE), { recursive: true });
					const tmp = FAVOURITES_FILE + '.tmp';
					fs.writeFileSync(tmp, fs.readFileSync(src));
					fs.renameSync(tmp, FAVOURITES_FILE);
				} catch (e) {}
			}
			n++;
		}
		const mImages = path.join(MIRROR_DIR, 'images');
		const pImages = path.join(__dirname, 'images');
		if (fs.existsSync(mImages)) {
			try {
				if (!fs.existsSync(pImages)) fs.mkdirSync(pImages, { recursive: true });
			} catch (e) {}
			for (const f of fs.readdirSync(mImages)) {
				const s = path.join(mImages, f), d = path.join(pImages, f);
				if (!fs.statSync(s).isFile()) continue;
				let need = true;
				try { need = fs.statSync(d).size !== fs.statSync(s).size; } catch (e) {}
				if (need) { fs.copyFileSync(s, d); n++; }
			}
		}
		this.commandRouter.pushToastMessage('success', tStr('Восстановление из зеркала'),
			tStr('Восстановлено из зеркала: файлов ') + n, null, 86400000);
	} catch (e) {
		try {
			this.commandRouter.pushToastMessage('error', tStr('Восстановление из зеркала'),
				tStr('Ошибка: ') + e.message);
		} catch (e2) {}
	}
	defer.resolve();
	return defer.promise;
};

RadioForMe.prototype.saveNativeSnapshot = function () {
	try {
		if (!fs.existsSync(FAVOURITES_FILE)) return;
		const raw = fs.readFileSync(FAVOURITES_FILE, 'utf8');
		JSON.parse(raw); // пишем только валидный JSON
		if (!raw.trim()) return;
		mirrorWrite(SNAPSHOT_FILE, raw);
	} catch (e) {
		try { this.logger.error('[radio-for-me] saveNativeSnapshot: ' + e.message); } catch (e2) {}
	}
};

// Одноразовый перенос станций в нативное хранилище: v2.0.5 — сначала снимок
// из папки плагина (все станции разом), затем прежний посев из stations.json
RadioForMe.prototype.migrateSeed = function () {
	const self = this;
	return this.getNativeStationsStrict().then(function (native) {
		if (native.length) { self.saveNativeSnapshot(); return libQ.resolve(); }
		// снимок нативного списка из папки плагина
		try {
			const raw = fs.readFileSync(SNAPSHOT_FILE, 'utf8');
			const snap = JSON.parse(raw);
			if (Array.isArray(snap) && snap.length) {
				fs.mkdirSync(path.dirname(FAVOURITES_FILE), { recursive: true });
				const tmp = FAVOURITES_FILE + '.tmp';
				fs.writeFileSync(tmp, raw);
				fs.renameSync(tmp, FAVOURITES_FILE);
				self.logger.info('[radio-for-me] «Мои веб-радио» засеяны из снимка: ' + snap.length);
				return libQ.resolve();
			}
		} catch (e) {}
		// прежний путь: посев из библиотеки stations.json
		const data = self.loadData();
		const seed = (data.stations || []).filter(function (s) { return s.name && s.uri; });
		if (!seed.length) return libQ.resolve();
		let chain = libQ.resolve();
		seed.forEach(function (s) {
			chain = chain.then(function () {
				return self.commandRouter.playListManager.addToMyWebRadio('webradio', s.name, s.uri);
			});
		});
		self.logger.info('[radio-for-me] перенесено в «Мои веб-радио»: ' + seed.length);
		return chain.then(function () { self.saveNativeSnapshot(); });
	}).fail(function (e) {
		try { self.logger.warn('[radio-for-me] migrateSeed: нативный список недоступен — пересев отменён (' + (e && e.message ? e.message : e) + ')'); } catch (e2) {}
		return libQ.resolve();
	});
};
RadioForMe.prototype.listRoot = function () {
	const self = this;
	return this.getNativeStations().then(function (stations) {
		try {
			// v2.0.39: подчистка сирот переехала в проверку станций (checkExisting)
			const data = self.loadData();
			const counts = {};
			stations.forEach(function (s) {
				const c = self.categoryOf(s.uri, data) || 'unsorted';
				counts[c] = (counts[c] || 0) + 1;
			});
			const cats = data.categories.slice().sort(function (a, b) {
				return self.cmpRu(a.label, b.label);
			});
			const items = cats.map(function (cat) {
				const n = counts[cat.id] || 0;
				const art = self.catImageUrl(cat.id);
				const item = {
					type: 'folder',
					title: tStr(cat.label) + ' — ' + n + ' ' + self.stationWord(n),
					artist: '',
					album: '',
					uri: ROOT + '/category/' + cat.id
				};
				// Картинка в сетке и иконка несовместимы: иконку отдаём только без картинки
				if (art) item.albumart = art;
				else item.icon = 'fa fa-microphone';
				return item;
			});
			items.push({
				type: 'folder',
				title: tStr('Без категории') + ' — ' + (counts.unsorted || 0),
				artist: '',
				album: '',
				icon: 'fa fa-inbox',
				uri: ROOT + '/category/unsorted'
			});
			items.push({
				type: 'folder',
				title: tStr('Все станции') + ' — ' + stations.length,
				artist: '',
				album: '',
				icon: 'fa fa-list',
				uri: ROOT + '/category/all'
			});
			return {
				navigation: {
					prev: { uri: 'music-library' },
					lists: [{ title: tStr('Мои радио'), availableListViews: ['list', 'grid'], items: items }]
				}
			};
		} catch (e) {
			self.logger.error('[radio-for-me] listRoot: ' + e.stack);
			return { navigation: { prev: { uri: 'music-library' }, lists: [{ title: tStr('Мои радио'), availableListViews: ['list', 'grid'], items: [] }] } };
		}
	});
};

RadioForMe.prototype.listCategory = function (curUri) {
	const self = this;
	const catId = curUri.split('/').pop();
	return this.getNativeStations().then(function (stations) {
		try {
			// v2.0.39: подчистка сирот переехала в проверку станций (checkExisting)
			const data = self.loadData();
			let cat = null;
			data.categories.forEach(function (c) { if (c.id === catId) cat = c; });

			let list = stations;
			if (catId !== 'all') {
				list = stations.filter(function (s) {
					return (self.categoryOf(s.uri, data) || 'unsorted') === catId;
				});
			}

			list = list.slice().sort(function (a, b) {
				return self.cmpRu(a.name, b.name);
			});

			// v2.0.48: расширенные данные — резолв резервов к первичным адресам
			let extStations = [];
			try { const ed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); if (ed && Array.isArray(ed.stations)) extStations = ed.stations; } catch (e0) {}
			const primaryOf = function (u) {
				const want = String(u).trim();
				for (const r of extStations) {
					if (!r || !r.uri) continue;
					if (String(r.uri).trim() === want) return r.uri;
					if (Array.isArray(r.alternates) && r.alternates.some(function (a) { return String(a).trim() === want; })) return r.uri;
				}
				return u;
			};
			const items = list.map(function (s) {
				const art = self.logoByEnc(self.encodeId(primaryOf(s.uri))) || self.volumioLogoUrl(s.uri);
				const item = {
					service: 'webradio',
					type: 'mywebradio',
					artist: '',
					album: '',
					title: s.name,
					uri: s.uri,
					albumart: art || undefined
				};
				// В сетке иконка рисуется поверх обложки — отдаём её только станциям без логотипа
				if (!art) item.icon = 'fa fa-microphone';
				return item;
			});


			const title = catId === 'all' ? tStr('Все станции') : (catId === 'unsorted' ? tStr('Без категории') : (cat ? tStr(cat.label) : catId));
			return {
				navigation: {
					prev: { uri: ROOT },
					lists: [{ title: title, availableListViews: ['list', 'grid'], items: items }]
				}
			};
		} catch (e) {
			self.logger.error('[radio-for-me] listCategory: ' + e.stack);
			return { navigation: { prev: { uri: ROOT }, lists: [{ title: tStr('Категория'), availableListViews: ['list', 'grid'], items: [] }] } };
		}
	});
};

RadioForMe.prototype.loadData = function () {
	try {
		const data = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8'));
		if (data && Array.isArray(data.categories)) {
			if (!data.map) data.map = {};
			if (!Array.isArray(data.stations)) data.stations = [];
			return data;
		}
	} catch (e) {
		this.logger.error('[radio-for-me] не удалось прочитать stations.json: ' + e.message);
	}
	return { categories: [], stations: [], map: {} };
};
// === Дополнение: ИЗОЛЯТОР всегда в конце списка категорий ===
// Оборачиваем штатную функцию сравнения cmpRu. ВАЖНО: cmpRu вызывается
// с метками категорий (строками), поэтому проверяем и строки, и объекты.
// Категория «ИЗОЛЯТОР» (карантин мёртвых станций из radio-importer)
// уходит в конец любого сортированного списка категорий. Служебные
// пункты «Без категории» и «Все станции» добавляются после сортировки
// и остаются самыми последними
(function () {
	var origCmp = RadioForMe.prototype.cmpRu;
	RadioForMe.prototype.cmpRu = function (a, b) {
		var la = (a && typeof a === 'object') ? a.label : a;
		var lb = (b && typeof b === 'object') ? b.label : b;
		var ia = la === 'ИЗОЛЯТОР';
		var ib = lb === 'ИЗОЛЯТОР';
		if (ia && !ib) return 1;
		if (!ia && ib) return -1;
		return origCmp.call(this, a, b);
	};
})();

const http = require('http');
const https = require('https');
const url = require('url');
const FAVOURITES_FILE = '/data/favourites/my-web-radio';
// v2.0.5: снимок нативного списка — копия в папке плагина (попадает в tar и ZIP)
const SNAPSHOT_FILE = path.join(__dirname, 'native-my-web-radio.json');

// ===== v2.0.51: зеркало данных в /data/rfm-mirror =====
// Установщик Volumio сносит каталог плагина при переустановке. Зеркало хранит
// копии данных вне его зоны: пишется само (дебаунс 2 с после любой записи),
// возвращается на старте, если файлы пропали, и доступно кнопкой
// «Восстановить данные из зеркала» в настройках.
const MIRROR_DIR = '/data/rfm-mirror';
const MIRROR_FILES = ['stations.json', 'stations-data.json', 'config.json', 'native-my-web-radio.json', 'spb.json'];
let _mirrorTimer = null;

// config.json зеркалится из активного пути Volumio, остальные файлы — из
// папки плагина. Шаблон config.json в папке плагина для зеркала не годится.
function mirrorDataPath(f) {
	if (f === 'config.json') return ACTIVE_CONFIG_FILE || path.join(__dirname, f);
	return path.join(__dirname, f);
}

function scheduleMirror() {
	if (_mirrorTimer) return;
	_mirrorTimer = setTimeout(function () {
		_mirrorTimer = null;
		runMirrorSync();
	}, 2000);
}

let _atomicWriteSeq = 0;

// Атомарная запись: пишем во временный файл рядом, сбрасываем на диск и
// переименовываем. Обрыв питания/рестарт не оставит полузаписанный JSON.
function atomicWriteFileSync(p, data) {
	const dir = path.dirname(p);
	try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
	const tmp = p + '.tmp-' + process.pid + '-' + (++_atomicWriteSeq);
	let fd = null;
	try {
		const existed = fs.existsSync(p);
		let oldMode = null;
		let oldUid = null;
		let oldGid = null;
		if (existed) {
			try {
				const st = fs.statSync(p);
				oldMode = st.mode & 0o777;
				oldUid = st.uid;
				oldGid = st.gid;
			} catch (eSt) {}
		}
		fd = fs.openSync(tmp, 'w');
		fs.writeFileSync(fd, data);
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = null;
		if (oldMode !== null) {
			try { fs.chmodSync(tmp, oldMode); } catch (eMode) {}
		}
		if (oldUid !== null && oldGid !== null) {
			try { fs.chownSync(tmp, oldUid, oldGid); } catch (eOwner) {}
		}
		fs.renameSync(tmp, p);
	} catch (e) {
		if (fd !== null) { try { fs.closeSync(fd); } catch (eClose) {} }
		try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (eUnlink) {}
		throw e;
	}
}

// Обёртка записи: атомарная запись плюс планирование зеркального прогона
function mirrorWrite(p, data) {
	atomicWriteFileSync(p, data);
	scheduleMirror();
}

function runMirrorSync() {
	try {
		if (!fs.existsSync(MIRROR_DIR)) fs.mkdirSync(MIRROR_DIR, { recursive: true });
		for (const f of MIRROR_FILES) {
			const src = mirrorDataPath(f);
			if (!fs.existsSync(src)) continue;
			try { fs.copyFileSync(src, path.join(MIRROR_DIR, f)); } catch (e) {}
		}
		const srcImages = path.join(__dirname, 'images');
		const dstImages = path.join(MIRROR_DIR, 'images');
		if (fs.existsSync(srcImages)) {
			try {
				if (!fs.existsSync(dstImages)) fs.mkdirSync(dstImages, { recursive: true });
				for (const f of fs.readdirSync(srcImages)) {
					const s = path.join(srcImages, f), d = path.join(dstImages, f);
					if (!fs.statSync(s).isFile()) continue;
					let need = true;
					try { need = fs.statSync(d).size !== fs.statSync(s).size; } catch (e) {}
					if (need) fs.copyFileSync(s, d);
				}
				for (const f of fs.readdirSync(dstImages)) {
					if (!fs.existsSync(path.join(srcImages, f))) { try { fs.unlinkSync(path.join(dstImages, f)); } catch (e) {} }
				}
			} catch (e) {}
		}
	} catch (e) {}
}

// На старте: вернуть из зеркала только те файлы, которых нет в каталоге плагина
function mirrorRestoreMissing() {
	try {
		if (!fs.existsSync(MIRROR_DIR)) return 0;
		let restored = 0;
		for (const f of MIRROR_FILES) {
			const srcF = path.join(MIRROR_DIR, f);
			const dstF = mirrorDataPath(f);
			if (fs.existsSync(srcF) && !fs.existsSync(dstF)) {
				try { fs.copyFileSync(srcF, dstF); restored++; } catch (e) {}
			}
		}
		const mImages = path.join(MIRROR_DIR, 'images');
		const pImages = path.join(__dirname, 'images');
		if (fs.existsSync(mImages)) {
			try {
				if (!fs.existsSync(pImages)) fs.mkdirSync(pImages, { recursive: true });
				for (const f of fs.readdirSync(mImages)) {
					const s = path.join(mImages, f), d = path.join(pImages, f);
					if (!fs.statSync(s).isFile()) continue;
					if (fs.existsSync(d)) continue;
					fs.copyFileSync(s, d);
					restored++;
				}
			} catch (e) {}
		}
		runMirrorSync(); // на каждом старте зеркало актуализируется
		return restored;
	} catch (e) {
		return 0;
	}
}
// Расширенные данные (логотипы, категории, резервные потоки, изолятор)
// храним рядом с плагином: в нативный файл «МОИ РАДИО» пишем только базовые поля
const DATA_FILE = path.join(__dirname, 'stations-data.json');
const EXPORT_FILE = path.join(__dirname, 'export-my-radio.json');
const ARCHIVE_FILE = path.join(__dirname, 'radio-images-backup.zip');

// Имя категории-изолятора. Создаётся по умолчанию и восстанавливается
// при каждом обращении к данным — удалять её бессмысленно
const QUARANTINE_CAT = 'ИЗОЛЯТОР';
// Идентификатор этой категории в радио-библиотеке (stations.json): постоянный,
// чтобы перемещения туда-обратно не плодили категории
const QUARANTINE_CAT_ID = 'quarantine';

// Радио-библиотека — источник логотипов и хозяин дерева категорий в интерфейсе
const LIB_LOGO_BASE = '/albumart?sourceicon=music_service/radio-for-me/images/';

// Постоянные ссылки на выгрузки (показываем в полях на странице плагина)
const EXPORT_URL = 'http://volumio.local/albumart?sourceicon=music_service/radio-for-me/export-my-radio.json';
const ARCHIVE_URL = 'http://volumio.local/albumart?sourceicon=music_service/radio-for-me/radio-images-backup.zip';
const M3U_FILE = path.join(__dirname, 'export-my-radio.m3u');
const M3U_URL = 'http://volumio.local/albumart?sourceicon=music_service/radio-for-me/export-my-radio.m3u';

// Места поиска архива, если пользователь не указал путь: домашняя папка и сам плагин.
// Флешки в /mnt функция restoreLibrary обыщет отдельно — путь к ним заранее не известен
const RESTORE_ZIP_CANDIDATES = ['/home/volumio/radio-images-backup.zip', ARCHIVE_FILE];












// === Чтение и запись расширенных данных ===

function readDataFile() {
	try {
		const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
		if (d && Array.isArray(d.stations)) {
			if (!Array.isArray(d.categories)) d.categories = [];
			ensureQuarantineCategory(d);
			return d;
		}
	} catch (e) {}
	return { format: 'radio-importer-data', version: 1, categories: [{ label: QUARANTINE_CAT, protected: true }], stations: [] };
}

function writeDataFile(d) {
	ensureQuarantineCategory(d);
	mirrorWrite(DATA_FILE, JSON.stringify(d, null, 2) + '\n');
}

// Гарантируем существование категории ИЗОЛЯТОР: в чём бы ни была причина
// её потери, при следующем обращении к данным она будет на месте
function ensureQuarantineCategory(data) {
	if (!Array.isArray(data.categories)) data.categories = [];
	for (const c of data.categories) {
		if (c && (c.label === QUARANTINE_CAT || c === QUARANTINE_CAT)) return;
	}
	data.categories.push({ label: QUARANTINE_CAT, protected: true });
}

// Найти запись станции по любому её адресу или создать новую
function ensureStationRec(data, uri, name) {
	const want = String(uri).trim();
	for (const r of data.stations) {
		if (!r || !r.uri) continue;
		if (String(r.uri).trim() === want) return r;
		if (Array.isArray(r.alternates) && r.alternates.some(function (a) { return String(a).trim() === want; })) return r;
	}
	const rec = { uri: want, name: name || want };
	data.stations.push(rec);
	return rec;
}

// Попытка восстановить прежнюю категорию по имени станции:
// «Radio Club 80 — Latino Hits…» → «Radio Club 80», если такая категория есть.
// Спасает записи старого карантина, у которых origCategory не сохранился
function guessOrigCategory(data, rec) {
	const guess = String(rec.name || '').split(' — ')[0].trim();
	if (!guess) return '';
	for (const c of (data.categories || [])) {
		const label = (typeof c === 'string') ? c : (c && c.label);
		if (label === guess) return guess;
	}
	return '';
}

// Перевод станций в изолятор: категория меняется на ИЗОЛЯТОР, прежняя
// сохраняется в origCategory. Счётчик попыток растёт при каждом провале
function quarantineMark(data, items) {
	for (const it of items) {
		if (!it || !it.uri) continue;
		const rec = ensureStationRec(data, it.primary || it.uri, it.name);
		rec.uri = it.primary || it.uri;
		if (it.name) rec.name = it.name;
		if (it.logo) rec.logo = it.logo;
		if (Array.isArray(it.alternates) && it.alternates.length) rec.alternates = it.alternates;
		if (it.catlogo) rec.catlogo = it.catlogo;
		if (rec.category !== QUARANTINE_CAT) {
			rec.origCategory = it.category || rec.category || '';
			if (!rec.origCategory) rec.origCategory = guessOrigCategory(data, rec);
			rec.category = QUARANTINE_CAT;
			rec.quarantinedAt = new Date().toISOString();
		}
		rec.attempts = (rec.attempts || 0) + 1;
	}
}

// Возврат станции из изолятора в прежнюю категорию. true — была в изоляторе
function restoreRecCategory(rec, data) {
	if (rec.category !== QUARANTINE_CAT) return false;
	rec.category = rec.origCategory || guessOrigCategory(data, rec) || '';
	delete rec.origCategory;
	delete rec.quarantinedAt;
	delete rec.attempts;
	return true;
}

// === Синхронизация с радио-библиотекой ===
// Интерфейс рисует дерево категорий из stations.json радио-библиотеки,
// поэтому перемещения в ИЗОЛЯТОР (и обратно) должны быть видны и там.
// Категория ИЗОЛЯТОР создаётся в библиотеке с постоянным id 'quarantine'.
// Станции сопоставляются по адресу; если станции в библиотеке нет, а она
// в изоляторе — добавляем, чтобы папка была видна и наполнена.
// Прежняя категория библиотеки сохраняется в поле origLabCat и возвращается
// при выходе из изолятора. Если прежняя категория библиотеки неизвестна,
// пробуем метку из origCategory; при отсутствии такой категории в библиотеке
// создаём её. Библиотека пишется только при реальных изменениях, с .bak

function syncLabor(data) {
	let lab;
	try {
		lab = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8'));
	} catch (e) {
		return 0;
	}
	if (!lab || !Array.isArray(lab.stations)) return 0;
	// v2.0.48: снимок до изменений — .bak должен позволять откат
	const labBak = JSON.stringify(lab, null, 2) + '\n';
	if (!Array.isArray(lab.categories)) lab.categories = [];

	let hasQuar = false;
	for (const c of lab.categories) {
		if (c && (c.id === QUARANTINE_CAT_ID || c.label === QUARANTINE_CAT)) { hasQuar = true; break; }
	}
	if (!hasQuar) lab.categories.push({ id: QUARANTINE_CAT_ID, label: QUARANTINE_CAT });

	const laborByUri = {};
	for (const s of lab.stations) {
		if (!s || !s.uri) continue;
		laborByUri[String(s.uri).trim()] = s;
	}
	const labelToId = {};
	for (const c of lab.categories) {
		if (c && c.label) labelToId[c.label] = c.id;
	}

	let changes = 0;
	for (const rec of data.stations) {
		if (!rec || !rec.uri) continue;
		const uris = [rec.uri].concat(Array.isArray(rec.alternates) ? rec.alternates : []);
		let ls = null;
		for (const u of uris) {
			ls = laborByUri[String(u).trim()];
			if (ls) break;
		}
		const quar = rec.category === QUARANTINE_CAT;

		if (!ls) {
			if (!quar) continue; // живые станции в библиотеку не дублируем
			ls = { name: rec.name || rec.uri, uri: rec.uri, category: QUARANTINE_CAT_ID };
			lab.stations.push(ls);
			laborByUri[String(rec.uri).trim()] = ls;
			changes++;
			continue;
		}

		if (quar) {
			if (ls.category !== QUARANTINE_CAT_ID) {
				// запоминаем, где станция жила в библиотеке, чтобы вернуть на место
				if (!rec.origLabCat) rec.origLabCat = ls.category || '';
				ls.category = QUARANTINE_CAT_ID;
				changes++;
			}
		} else if (ls.category === QUARANTINE_CAT_ID) {
			let target = rec.origLabCat || '';
			if (!target && rec.origCategory) {
				if (labelToId[rec.origCategory]) {
					target = labelToId[rec.origCategory];
				} else {
					// категории в библиотеке нет — создаём, чтобы возврат был честным
					const id = 'imp_' + crypto.createHash('md5').update(rec.origCategory).digest('hex').slice(0, 12);
					lab.categories.push({ id: id, label: rec.origCategory });
					labelToId[rec.origCategory] = id;
					target = id;
				}
			}
			ls.category = target;
			delete rec.origLabCat;
			changes++;
		}
	}

	if (changes) {
		try {
			fs.writeFileSync(STATIONS_FILE + '.bak', labBak);
			mirrorWrite(STATIONS_FILE, JSON.stringify(lab, null, 2) + '\n');
		} catch (e) {
			return 0;
		}
	}
	return changes;
}



// === Импорт ===

RadioForMe.prototype.savePlaylist = function (data) {
	const self = this;
		const defer = libQ.defer();
	try {
		const content = String((data && data.playlist_content) || '').trim();
		// v1.5: страховка — состояние до импорта. Файлы .pre-import
		// возвращают всё одной командой cp, если импорт пошёл не так
		try {
			for (const f of [DATA_FILE, STATIONS_FILE]) {
				if (fs.existsSync(f)) fs.copyFileSync(f, f + '.pre-import');
			}
		} catch (e) {}
		const merge = (data && data.merge_mode !== undefined) ? !!data.merge_mode : true;

		if (!content) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Поле пустое — вставьте список'));
			defer.resolve();
			return defer.promise;
		}
		const parsed = parseInput(content);
		if (!parsed || !parsed.length) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Не удалось распознать ни одной станции'));
			defer.resolve();
			return defer.promise;
		}
		// v1.6: битые категории (символы 0x80–0x9F и 0xFFFD в живом тексте не
		// встречаются) в базу не попадают. Известная метка — остаётся; иначе
		// мусорная метка от ИЗОЛЯТОРА сопоставляется по длине (она вдвое
		// длиннее оригинала); без однозначного совпадения — «Без категории»
		const knownCats = readDataFile().categories.map(function (c) { return c.label; });
		for (const it of parsed) {
			if (!it || !it.category) continue;
			if (/[\u0080-\u009F\uFFFD]/.test(it.category) && knownCats.indexOf(it.category) === -1) {
				const half = knownCats.filter(function (k) { return k.length * 2 === it.category.length; });
				it.category = (half.length === 1) ? half[0] : '';
				if (!it.category) self.logger.warn('[radio-for-me] импорт: битая категория отброшена, станция — в «Без категории»');
			}
		}

		// Записи с флагом quarantine (из старых бэкапов) — сразу в категорию
		// ИЗОЛЯТОР с сохранением прежней категории; проверим их на общих
		// основаниях: вдруг за время хранения они ожили
		const flagged = parsed.filter(function (s) { return s.quarantine; });
		const normalRaw = parsed.filter(function (s) { return !s.quarantine; });
		for (const f of flagged) {
			f.category = QUARANTINE_CAT;
			if (typeof f.origCategory !== 'string') f.origCategory = '';
		}

		// Резервные потоки: записи с одинаковой категорией и одинаковым именем
		// (без пометки «резерв») склеиваются в одну станцию — первый адрес
		// становится основным, остальные идут в запас.
		// ВАЖНО: parseInput для m3u уже возвращает сгруппированный список с
		// alternates — здесь группировка вызывается ещё раз лишь для JSON-вставок,
		// где группировка ещё не была сделана. Функция при этом сохраняет
		// уже собранные резервы (g.alternates копируется, а не теряется)
		const all = groupAlternates(grouped(normalRaw).concat(flagged));

		// Дубликаты по любому адресу группы: остаётся ПЕРВАЯ (старая) запись —
		// у неё привязки категории и логотипа. Поздние дубли пропускаются,
		// их уникальные потоки переносятся в выжившую запись (v2.0.46)
		const keptBy = {};
		const unique = [];
		let dupCount = 0;
		for (const s of all) {
			const uris = [s.uri].concat(s.alternates || []);
			let surv = null;
			for (const u of uris) {
				const k = self.streamKey(u);
				if (k && keptBy[k]) { surv = keptBy[k]; break; }
			}
			if (surv) {
				dupCount++;
				if (!surv.category && s.category) surv.category = s.category;
				if (!surv.origCategory && s.origCategory) surv.origCategory = s.origCategory;
				for (const u of uris) {
					const k = self.streamKey(u);
					if (!k || keptBy[k]) continue;
					if (!Array.isArray(surv.alternates)) surv.alternates = [];
					if (!surv.alternates.some(function (a) { return self.streamKey(a) === k; })) surv.alternates.push(u);
					keptBy[k] = surv;
				}
				continue;
			}
			for (const u of uris) keptBy[self.streamKey(u)] = s;
			unique.push(s);
		}

		if (!unique.length) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Не удалось распознать ни одной станции'));
			defer.resolve();
			return defer.promise;
		}

		let totalStreams = 0;
		for (const s of unique) totalStreams += 1 + (s.alternates ? s.alternates.length : 0);
		let flaggedCount = 0;
		for (const s of unique) if (s.category === QUARANTINE_CAT) flaggedCount++;

		self.commandRouter.pushToastMessage('info', tStr('Импорт радио'),
			tStr('Проверяю доступность ') + unique.length + tStr(' станций (') + totalStreams + tStr(' потоков)') +
			(dupCount ? tStr(' (дубликатов в списке: ') + dupCount + ')' : '') +
			(flaggedCount ? tStr(' (в ИЗОЛЯТОРЕ из бэкапа: ') + flaggedCount + ')' : ''));

		const checkStart = Date.now();
		let checkDone = 0;
		let checkTotalN = 0;
		let checkLastName = '';
		// Пульс: тост обновляется каждые 2 секунды независимо от того,
		// завершилась ли какая-то станция — окно прогресса больше не исчезает,
		// и по «Прошло» всегда видно, что процесс жив
		const checkHb = setInterval(function () {
			const el = Math.round((Date.now() - checkStart) / 1000);
			if (el > 3600) { clearInterval(checkHb); return; }
			const t = el < 60 ? (el + tStr(' с')) : (Math.floor(el / 60) + tStr(' мин ') + (el % 60) + tStr(' с'));
			self.commandRouter.pushToastMessage('info',
				tStr('Проверка станций: ') + checkDone + tStr(' из ') + (checkTotalN || '…'),
				tStr('Прошло: ') + t + (checkLastName ? tStr('. Последняя: ') + checkLastName : ''),
				null, 2000);
		}, 2000);

		checkAll(unique, 4,
			function (n, total, name, ok) {
				self.logger.info('[radio-for-me] проверка ' + n + '/' + total + ' → ' + (ok ? 'OK' : 'FAIL') + ' ' + name);
				checkDone = n;
				checkTotalN = total;
				checkLastName = String(name || '').slice(0, 60) + (ok ? '' : tStr(' — не отвечает'));
			},
			function (alive, deadNames, switched, deadItems) {
				clearInterval(checkHb);
				try {
				if (!alive.length) {
					try {
						const d2 = readDataFile();
						d2.lastImport = tStr('Импорт отменён: ни одна станция не отвечает — похоже, проблема с интернетом (') + new Date().toLocaleString('ru-RU') + ')';
						writeDataFile(d2);
					} catch (e) {}
					self.commandRouter.pushToastMessage('error', tStr('Импорт радио'),
						tStr('Ни одна станция не отвечает — похоже, проблема с интернетом. Импорт отменён'));
					defer.resolve();
					return defer.promise;
				}

				// Ожившие записи из старого бэкапа возвращаем в прежнюю категорию
				for (const it of alive) {
					if (it.category === QUARANTINE_CAT && typeof it.origCategory === 'string') {
						it.category = it.origCategory;
					}
				}

				// Не ответившие — в категорию ИЗОЛЯТОР, но в список они войдут:
				// так мёртвые с импорта видны в интерфейсе и оживают сами
				const data = readDataFile();
				if (deadItems.length) {
					quarantineMark(data, deadItems);
					// v2.0.48: пишем сразу — saveExtended ниже перечитывает файл,
					// и пометки карантина затёрлись бы
					writeDataFile(data);
				}

				let current = [];
				try {
					const arr = JSON.parse(fs.readFileSync(FAVOURITES_FILE, 'utf8'));
					if (Array.isArray(arr)) current = arr;
				} catch (e) {}

				// Обогащаем логотипами из радио-библиотеки (cat_ + md5(uri)),
				// расширенные данные (включая резервы) — в stations-data.json
				enrichFromLibrary(alive);
				saveExtended(alive);
				const aliveNative = alive.map(toNative);
				const deadNative = deadItems.map(toNative);

				let result;
				if (merge) {
					result = current.slice();
					const seen = new Set();
					for (const e of current) {
						seen.add(self.streamKey(e.uri));
						// у существующих станций тоже учитываем резервы — дублей не будет
						const rec = findRecordByUri(e.uri);
						if (rec && Array.isArray(rec.alternates)) {
							for (const a of rec.alternates) seen.add(self.streamKey(a));
						}
					}
					for (const s of aliveNative) {
						if (!seen.has(self.streamKey(s.uri))) { result.push(s); seen.add(self.streamKey(s.uri)); }
					}
					for (const s of deadNative) {
						if (!seen.has(self.streamKey(s.uri))) { result.push(s); seen.add(self.streamKey(s.uri)); }
					}
				} else {
					result = aliveNative.concat(deadNative);
				}

				fs.mkdirSync(path.dirname(FAVOURITES_FILE), { recursive: true });
				fs.writeFileSync(FAVOURITES_FILE + '.bak', JSON.stringify(current, null, 2) + '\n');
				const tmp = FAVOURITES_FILE + '.tmp';
				fs.writeFileSync(tmp, JSON.stringify(result, null, 2) + '\n');
				fs.renameSync(tmp, FAVOURITES_FILE);
				self.saveNativeSnapshot();

				// v1.6: локальные логотипы из нашего M3U (rfm-logo) — в библиотеку
				try {
					const labM3u = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8'));
					// v2.0.48: снимок до изменений
					const labM3uBak = JSON.stringify(labM3u, null, 2) + '\n';
					let logoCh = 0;
					for (const it of alive) {
						if (it && it.rfmlogo) {
							const fM = path.join(IMAGES_DIR, it.rfmlogo);
							if (fs.existsSync(fM)) {
								labM3u.logos = labM3u.logos || {};
								const kM = self.encodeId(it.primary || it.uri);
								if (labM3u.logos[kM] !== it.rfmlogo) { labM3u.logos[kM] = it.rfmlogo; logoCh++; }
							}
						}
					}
					if (logoCh) {
						fs.writeFileSync(STATIONS_FILE + '.bak', labM3uBak);
						mirrorWrite(STATIONS_FILE, JSON.stringify(labM3u, null, 2) + '\n');
						self.logger.info('[radio-for-me] привязано локальных логотипов из M3U: ' + logoCh);
					}
				} catch (eLogo) {}

				const synced = syncLabor(data);
				if (synced) self.logger.info('[radio-for-me] библиотека синхронизирована: изменений ' + synced);

				self.mergeConfigValues({ playlist_content: content, merge_mode: merge });

				let summary;
				if (dupCount) summary = tStr('Дубликатов в списке пропущено: ') + dupCount + '. ';
				else summary = '';
				if (switched) summary += tStr('Резервов задействовано: ') + switched + '. ';
				if (merge) {
					summary += tStr('Добавлено станций: ') + (result.length - current.length) + tStr('. Всего в списке: ') + result.length;
				} else {
					summary += tStr('Загружено станций: ') + result.length;
				}
				if (deadItems.length) {
					summary += tStr('. В ИЗОЛЯТОР переведено: ') + deadItems.length + briefNames(deadItems.map(function (i) { return i.name || i.uri; }));
				}
				try {
					const d2 = readDataFile();
					// v1.5: при замене списка станции, ушедшие из «МОИ РАДИО»,
					// сохраняют данные — пометка offList запрещает sweepOrphans
					// их удалять. Полное удаление — через «Удалить станцию»
					if (!merge) {
						const keep = {};
						for (const s of result) { if (s && s.uri) keep[self.streamKey(s.uri)] = true; }
						for (const r of d2.stations) {
							if (!r || !r.uri) continue;
							if (keep[self.streamKey(r.uri)]) { delete r.offList; continue; }
							if (!r.offList) r.offList = true;
						}
					}
					d2.lastImport = summary + ' (' + new Date().toLocaleString('ru-RU') + ')';
					writeDataFile(d2);
				} catch (e) {}
				self.commandRouter.pushToastMessage('success', tStr('Импорт завершён'), summary, null, 86400000);
				defer.resolve();
				} catch (eImport) {
					try { clearInterval(checkHb); } catch (e1) {}
					try { self.logger.error('[radio-for-me] savePlaylist: ' + (eImport && eImport.stack ? eImport.stack : eImport)); } catch (e2) {}
					try {
						self.commandRouter.pushToastMessage('error', tStr('Импорт радио'),
							tStr('Ошибка: ') + (eImport && eImport.message ? eImport.message : eImport));
					} catch (e3) {}
					defer.resolve();
				}
			});
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Ошибка: ') + e.message);
		defer.resolve();
	}
	return defer.promise;

};

// Вспомогательная: группировка без изменения исходного массива
function grouped(list) {
	return groupAlternates(list);
}

// === Проверка уже загруженного списка ===
// Каждая станция проверяется по цепочке: первичный адрес, затем резервы,
// до трёх проходов. Мёртвые не удаляются — перемещаются в категорию
// ИЗОЛЯТОР (запись в «МОИ РАДИО» остаётся на своём месте). Станции из
// ИЗОЛЯТОРА проверяются на общих основаниях: ожили — автоматически
// возвращаются в прежнюю категорию. Если не ответил ни один поток —
// считаем это проблемой интернета и ничего не меняем

RadioForMe.prototype.checkExisting = function () {
	const self = this;
	try {
		let current = [];
		try {
			const arr = JSON.parse(fs.readFileSync(FAVOURITES_FILE, 'utf8'));
			if (Array.isArray(arr)) current = arr;
		} catch (e) {}

		if (!current.length) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Список «МОИ РАДИО» пуст — проверять нечего'));
			return;
		}

		const data = readDataFile();

		// v2.0.39: автоочистка осиротевших привязок — привязана к этой кнопке:
		// перед проверкой выметаются следы станций, которых нет в «Мои веб-радио»
		// (карантин и резервы живых станций не трогаются)
		const swept = self.sweepOrphans(current, true) || 0;

		// dataMap: любой адрес (первичный или резерв) ведёт к записи
		const dataMap = {};
		for (const r of data.stations) {
			if (!r || !r.uri) continue;
			dataMap[String(r.uri).trim()] = r;
			if (Array.isArray(r.alternates)) {
				for (const a of r.alternates) dataMap[String(a).trim()] = r;
			}
		}

		const mkItem = function (src) {
			const u = String(src.uri).trim();
			const rec = dataMap[u];
			if (rec && Array.isArray(rec.alternates) && rec.alternates.length) {
				return {
					name: src.name || src.title || rec.uri,
					uri: rec.uri, // проверка всегда начинается с первичного адреса
					alternates: rec.alternates.slice(),
					logo: rec.logo,
					category: rec.category || '',
					catlogo: rec.catlogo,
					_entry: src,
					_sourceUri: u
				};
			}
			return {
				name: src.name || src.title || u,
				uri: u,
				category: rec ? (rec.category || '') : '',
				_entry: src,
				_sourceUri: u
			};
		};

		const items = current.map(mkItem);
		let quarCount0 = 0;
		for (const it of items) {
			if (it.category === QUARANTINE_CAT) quarCount0++;
		}

		self.commandRouter.pushToastMessage('info', tStr('Импорт радио'),
			tStr('Проверяю ') + items.length + tStr(' станций (в ИЗОЛЯТОРЕ: ') + quarCount0 + ')');

		const checkStart = Date.now();
		let checkDone = 0;
		let checkTotalN = 0;
		let checkLastName = '';
		// Пульс: тост обновляется каждые 2 секунды независимо от того,
		// завершилась ли какая-то станция — окно прогресса больше не исчезает,
		// и по «Прошло» всегда видно, что процесс жив
		const checkHb = setInterval(function () {
			const el = Math.round((Date.now() - checkStart) / 1000);
			if (el > 3600) { clearInterval(checkHb); return; }
			const t = el < 60 ? (el + tStr(' с')) : (Math.floor(el / 60) + tStr(' мин ') + (el % 60) + tStr(' с'));
			self.commandRouter.pushToastMessage('info',
				tStr('Проверка станций: ') + checkDone + tStr(' из ') + (checkTotalN || '…'),
				tStr('Прошло: ') + t + (checkLastName ? tStr('. Последняя: ') + checkLastName : ''),
				null, 2000);
		}, 2000);

		checkAll(items, 4,
			function (n, total, name, ok) {
				self.logger.info('[radio-for-me] проверка ' + n + '/' + total + ' → ' + (ok ? 'OK' : 'FAIL') + ' ' + name);
				checkDone = n;
				checkTotalN = total;
				checkLastName = String(name || '').slice(0, 60) + (ok ? '' : tStr(' — не отвечает'));
			},
			function (alive, deadNames, switched, deadItems) {
				clearInterval(checkHb);
				if (!alive.length) {
					const msg = tStr('Не ответил ни один поток (') + items.length + tStr(' проверено) — похоже, проблема с интернетом. Ничего не менял');
					try {
						const d2 = readDataFile();
						d2.lastCheck = msg + ' (' + new Date().toLocaleString('ru-RU') + ')';
						writeDataFile(d2);
					} catch (e) {}
					self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), msg);
					return;
				}

				// v2.0.48: снимок до правок адресов — .bak должен позволять откат
				const curBak = JSON.stringify(current, null, 2) + '\n';
				// Список «МОИ РАДИО» не меняется по составу — только адреса живых
				for (const e of current) {
					const it = items.find(function (i) { return i._entry === e; });
					if (it && alive.indexOf(it) !== -1) {
						e.uri = it.uri; // выбранный живой адрес
					}
				}

				fs.writeFileSync(FAVOURITES_FILE + '.bak', curBak);
				const tmp = FAVOURITES_FILE + '.tmp';
				fs.writeFileSync(tmp, JSON.stringify(current, null, 2) + '\n');
				fs.renameSync(tmp, FAVOURITES_FILE);
				self.saveNativeSnapshot();

				// v2.0.40: карантин потоков — вердикты адресов уходят в deadStreams
				// записи станции: молчавшие во всех проходах получают пометку с
				// датой, ответившие — теряют её. Тап такие потоки не играет
				let qzN = 0;
				let rvN = 0;
				try {
					const ans = checkAll._lastAnswered || {};
					const sil = checkAll._lastSilent || {};
					const allUris = {};
					for (const r0 of data.stations) {
						if (!r0 || !r0.uri) continue;
						allUris[String(r0.uri).trim()] = r0;
						if (Array.isArray(r0.alternates)) {
							for (const a0 of r0.alternates) allUris[String(a0).trim()] = r0;
						}
					}
					for (const u0 of Object.keys(sil)) {
						const r0 = allUris[u0];
						if (!r0) continue;
						if (!r0.deadStreams || typeof r0.deadStreams !== 'object') r0.deadStreams = {};
						if (!r0.deadStreams[u0]) { r0.deadStreams[u0] = new Date().toISOString().slice(0, 10); qzN++; }
					}
					for (const u0 of Object.keys(ans)) {
						const r0 = allUris[u0];
						if (r0 && r0.deadStreams && r0.deadStreams[u0]) { delete r0.deadStreams[u0]; rvN++; }
					}
					if (qzN || rvN) writeDataFile(data);
					self.logger.info('[radio-for-me] карантин потоков: в карантин ' + qzN + ', ожило ' + rvN);
				} catch (eQ) {
					self.logger.error('[radio-for-me] карантин потоков: ' + eQ.message);
				}

				// Мёртвые — в категорию ИЗОЛЯТОР (запись остаётся в списке)
				if (deadItems.length) quarantineMark(data, deadItems);

				// Живые: обновление данных; вернувшиеся из ИЗОЛЯТОРА — в прежнюю категорию
				let revived = 0;
				const reviveUris = [];
				for (const it of alive) {
					const rec = ensureStationRec(data, it.primary || it.uri, it.name);
					rec.uri = it.primary || it.uri;
					if (it.name) rec.name = it.name;
					if (Array.isArray(it.alternates) && it.alternates.length) rec.alternates = it.alternates;
					if (it._sourceUri) reviveUris.push(it._sourceUri);
					if (it.uri) reviveUris.push(it.uri);
					if (it.primary) reviveUris.push(it.primary);
					if (rec.uri) reviveUris.push(rec.uri);
					if (Array.isArray(rec.alternates)) reviveUris.push.apply(reviveUris, rec.alternates);
					if (restoreRecCategory(rec, data)) {
						it.category = rec.category;
						revived++;
					}
					if (it.primary && it.uri !== it.primary) rec.active = it.uri;
					else if (it.primary) delete rec.active; // основной ожил — снимаем пометку
					if (it.logo) rec.logo = it.logo;
					if (it.catlogo) rec.catlogo = it.catlogo;
				}
				writeDataFile(data);

				const synced = syncLabor(data);
				if (synced) self.logger.info('[radio-for-me] библиотека синхронизирована: изменений ' + synced);
				// Ручной ИЗОЛЯТОР живёт в config.json: снимаем его у живых станций
				// и возвращаем прежнюю категорию, сохранённую при назначении.
				try {
					const cfgRevived = self.reviveConfigCategories(reviveUris);
					if (cfgRevived) self.logger.info('[radio-for-me] снят ручной ИЗОЛЯТОР в config: ' + cfgRevived);
				} catch (eCfgR) {}

				enrichFromLibrary(alive);
				saveExtended(alive);

				let finalQuar = 0;
				for (const r of data.stations) {
					if (r && r.category === QUARANTINE_CAT && current.some(function (e) { return e && String(e.uri).trim() === String(r.uri).trim(); })) finalQuar++;
				}

				let summary = tStr('Живых: ') + alive.length + tStr(' из ') + items.length + '.';
				if (revived) summary += tStr(' Вернулось из ИЗОЛЯТОРА: ') + revived + '.';
				if (switched) summary += tStr(' Переключено на резерв: ') + switched + '.';
				if (qzN) summary += ' ' + tStr('Потоков в карантин: ') + qzN + '.';
				if (rvN) summary += ' ' + tStr('Ожило потоков: ') + rvN + '.';
				if (deadItems.length) {
					summary += tStr(' В ИЗОЛЯТОР переведено: ') + deadItems.length + briefNames(deadItems.map(function (i) { return i.name || i.uri; }));
				}
				summary += tStr(' Всего в ИЗОЛЯТОРЕ: ') + finalQuar + '.';
				// v2.0.39: отчёт о подчистке сирот — кнопка отвечает за оба дела
				if (swept) summary += ' ' + tStr('Очищено привязок: ') + swept + '.';
				if (synced) summary += tStr(' Библиотека обновлена: изменений ') + synced + '.';
				// Итог сохраняется в расширенные данные — его можно прочитать
				// в секции «О плагине» настроек, тост в интерфейсе недолговечен
				try {
					const d2 = readDataFile();
					d2.lastCheck = summary + ' (' + new Date().toLocaleString('ru-RU') + ')';
					writeDataFile(d2);
				} catch (e) {}
				self.commandRouter.pushToastMessage('success', tStr('Проверка завершена'), summary, null, 86400000);
			});
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Ошибка: ') + e.message);
	}
};

// v2.0.41: обработчик секции «ИЗОЛЯТОР потоков» — действия над карантином потоков.
// Работает с теми же структурами, что и карантин проверки: deadStreams записи
// станции в stations-data.json, резервы — alternates. После любой операции
// откройте настройки заново (F5).
RadioForMe.prototype.quarantineAction = function (payload) {
	const self = this;
	const defer = libQ.defer();
	const action = String(self.plainValue(payload.qz_action) || "").trim();
	const stream = String(self.plainValue(payload.qz_stream) || "").trim();
	const newAddr = String(self.plainValue(payload.qz_addr) || "").trim();
	if (!action) { self.toast("info", tStr("Выберите действие")); defer.resolve({}); return defer.promise; }
	if (!stream) { self.toast("info", tStr("Выберите поток")); defer.resolve({}); return defer.promise; }
	try {
		const data = readDataFile();
		let rec = null;
		for (const r of data.stations) {
			if (!r || !r.uri) continue;
			if (String(r.uri).trim() === stream) { rec = r; break; }
			if (Array.isArray(r.alternates) && r.alternates.some(function (a) { return String(a).trim() === stream; })) { rec = r; break; }
		}
		if (!rec) { self.toast("error", tStr("Выберите поток")); defer.resolve({}); return defer.promise; }
		if (!rec.deadStreams || typeof rec.deadStreams !== "object") rec.deadStreams = {};
		const isPrimary = String(rec.uri).trim() === stream;
		if (action === "revive") {
			if (rec.deadStreams[stream]) { delete rec.deadStreams[stream]; writeDataFile(data); self.toast("success", tStr("Поток оживлён: ") + stream); }
			else self.toast("info", tStr("Поток отвечает: ") + stream);
		} else if (action === "check") {
			checkStream(stream, function (ok) {
				if (ok) {
					if (rec.deadStreams[stream]) { delete rec.deadStreams[stream]; writeDataFile(data); }
					self.toast("success", tStr("Поток отвечает: ") + stream);
				} else {
					self.toast("error", tStr("Поток не отвечает: ") + stream);
				}
			});
		} else if (action === "replace") {
			if (isPrimary) {
				self.toast("error", tStr("Первичный адрес защищён — операция отменена"));
			} else if (!newAddr) {
				self.toast("info", tStr("Замена адреса: впишите новый адрес"));
			} else if (String(rec.uri).trim() === newAddr || (Array.isArray(rec.alternates) && rec.alternates.some(function (a) { return String(a).trim() === newAddr; }))) {
				self.toast("info", tStr("Адрес не изменён — совпадает с текущим"));
			} else if (self.streamKey(rec.uri) === self.streamKey(newAddr) || (Array.isArray(rec.alternates) && rec.alternates.some(function (a) { return self.streamKey(a) === self.streamKey(newAddr); }))) {
				self.toast("error", tStr("Дубликат существующего потока (http/https) — операция отменена"));
			} else {
				const idx = rec.alternates.indexOf(stream);
				if (idx === -1) { self.toast("error", tStr("Выберите поток")); }
				else {
					rec.alternates[idx] = newAddr;
					if (rec.deadStreams[stream]) delete rec.deadStreams[stream];
					if (rec.active && String(rec.active).trim() === stream) rec.active = newAddr;
					writeDataFile(data);
					self.toast("success", tStr("Адрес заменён: ") + newAddr);
				}
			}
		} else if (action === "add") {
			if (!newAddr) {
				self.toast("info", tStr("Добавление резерва: впишите адрес"));
			} else if (String(rec.uri).trim() === newAddr || (Array.isArray(rec.alternates) && rec.alternates.some(function (a) { return String(a).trim() === newAddr; }))) {
				self.toast("info", tStr("Адрес не изменён — совпадает с текущим"));
			} else if (self.streamKey(rec.uri) === self.streamKey(newAddr) || (Array.isArray(rec.alternates) && rec.alternates.some(function (a) { return self.streamKey(a) === self.streamKey(newAddr); }))) {
				self.toast("error", tStr("Дубликат существующего потока (http/https) — операция отменена"));
			} else {
				checkStream(newAddr, function (ok) {
					if (ok) {
						if (!Array.isArray(rec.alternates)) rec.alternates = [];
						rec.alternates.push(newAddr);
						writeDataFile(data);
						self.toast("success", tStr("Резерв добавлен: ") + newAddr);
					} else {
						self.toast("error", tStr("Проверка не удалась: ") + newAddr);
					}
				});
			}
		} else if (action === "delete") {
			if (isPrimary) {
				// v2.0.44: осиротевшая станция (нет в «Мои веб-радио») удаляется целиком
				let nativeLive = false;
				try {
					const arrN = JSON.parse(fs.readFileSync(FAVOURITES_FILE, "utf8"));
					if (Array.isArray(arrN)) {
						const pN = String(rec.uri).trim();
						for (const e of arrN) {
							if (e && String(e.uri).trim() === pN) { nativeLive = true; break; }
						}
					}
				} catch (e) {}
				if (nativeLive) {
					self.toast("error", tStr("Первичный адрес защищён — операция отменена"));
				} else {
					const urisN = [String(rec.uri).trim()];
					if (Array.isArray(rec.alternates)) rec.alternates.forEach(function (a) { const tN = String(a).trim(); if (tN) urisN.push(tN); });
					self.purgeStationData(urisN);
					self.toast("success", tStr("Станция удалена целиком: ") + (rec.name || rec.uri));
				}
			} else if (!rec.deadStreams[stream]) {
				self.toast("info", tStr("Удаление потока: выберите карантинный поток"));
			} else {
				const idx2 = Array.isArray(rec.alternates) ? rec.alternates.indexOf(stream) : -1;
				if (idx2 !== -1) rec.alternates.splice(idx2, 1);
				delete rec.deadStreams[stream];
				writeDataFile(data);
				self.toast("success", tStr("Поток удалён: ") + stream);
			}
		} else if (action === "makePrimary") {
			if (isPrimary) {
				self.toast("info", tStr("Выбранный поток уже первичный"));
			} else {
				const idxM = Array.isArray(rec.alternates) ? rec.alternates.indexOf(stream) : -1;
				if (idxM === -1) {
					self.toast("error", tStr("Выберите поток"));
				} else {
					const oldP = String(rec.uri).trim();
					// цепочка: выбранный резерв становится первичным, бывший первичный
					// уходит в конец резервов (карантинные пометки сохраняются — тап
					// мёртвый адрес обходит, проверка при ожилении оживит автоматически)
					rec.alternates.splice(idxM, 1);
					if (oldP && rec.alternates.indexOf(oldP) === -1) rec.alternates.push(oldP);
					rec.uri = stream;
					// привязки категории и логотипа переносятся на новый адрес:
					// ключ encodeId в config.json, карта и логотипы библиотеки,
					// файл логотипа в images/ и записи нативного списка
					const encOld = self.encodeId(oldP);
					const encNew = self.encodeId(stream);
					try {
						const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, "config.json");
						const cfg = JSON.parse(fs.readFileSync(f, "utf8") || "{}");
						let cfgChanged = false;
						if (cfg[encOld] !== undefined) { cfg[encNew] = cfg[encOld]; delete cfg[encOld]; cfgChanged = true; }
						if (cfgChanged) mirrorWrite(f, JSON.stringify(cfg, null, 2));
					} catch (e) {}
					try {
						const lab = self.loadData();
						let labChanged = false;
						if (lab.map && lab.map[oldP]) { lab.map[stream] = lab.map[oldP]; delete lab.map[oldP]; labChanged = true; }
						if (lab.logos && typeof lab.logos === "object" && lab.logos[encOld]) {
							lab.logos[encNew] = lab.logos[encOld];
							delete lab.logos[encOld];
							labChanged = true;
						}
						const baseOld = "logo_" + crypto.createHash("md5").update(oldP).digest("hex");
						const baseNew = "logo_" + crypto.createHash("md5").update(stream).digest("hex");
						for (const ext of LOGO_EXTS) {
							try {
								const fo = path.join(IMAGES_DIR, baseOld + "." + ext);
								const fn = path.join(IMAGES_DIR, baseNew + "." + ext);
								if (fs.existsSync(fo) && !fs.existsSync(fn)) { fs.renameSync(fo, fn); labChanged = true; }
							} catch (e) {}
						}
						for (const s of lab.stations) {
							if (s && String(s.uri).trim() === oldP) { s.uri = stream; labChanged = true; }
						}
						if (labChanged) mirrorWrite(STATIONS_FILE, JSON.stringify(lab, null, 2) + "\n");
					} catch (e) {}
					try {
						const arr = JSON.parse(fs.readFileSync(FAVOURITES_FILE, "utf8"));
						if (Array.isArray(arr)) {
							let natTouched = false;
							for (const e of arr) {
								if (e && String(e.uri).trim() === oldP) { e.uri = stream; natTouched = true; }
							}
							if (natTouched) {
								fs.writeFileSync(FAVOURITES_FILE + ".bak", JSON.stringify(arr, null, 2) + "\n");
								const tmp = FAVOURITES_FILE + ".tmp";
								fs.writeFileSync(tmp, JSON.stringify(arr, null, 2) + "\n");
								fs.renameSync(tmp, FAVOURITES_FILE);
								self.saveNativeSnapshot();
							}
						}
					} catch (e) {}
					writeDataFile(data);
					self.logger.info("[radio-for-me] сделать первичным: " + oldP + " → " + stream);
					self.toast("success", tStr("Первичный адрес сменён на: ") + stream + tStr(". Бывший первичный остался резервом"));
				}
			}
		} else {
			self.toast("info", tStr("Выберите действие"));
		}
		defer.resolve({});
	} catch (e) {
		self.logger.error("[radio-for-me] quarantineAction: " + e.stack);
		self.toast("error", tStr("Ошибка: ") + e.message);
		defer.reject(e);
	}
	return defer.promise;
};

// === Возврат всех записей из изолятора ===
// Без проверки: все станции категории ИЗОЛЯТОР возвращают прежнюю категорию.
// Список «МОИ РАДИО» не меняется — порядок и адреса остаются как были.
// Синхронизация с радио-библиотекой вернёт станции и в её дерево категорий.
// Если какая-то из возвращённых снова мертва, следующая проверка вернёт
// её в ИЗОЛЯТОР

RadioForMe.prototype.restoreQuarantine = function () {
	const self = this;
	try {
		const data = readDataFile();
		let restored = 0;
		for (const r of data.stations) {
			if (r && r.category === QUARANTINE_CAT && restoreRecCategory(r, data)) restored++;
		}

		if (!restored) {
			self.commandRouter.pushToastMessage('info', tStr('Возврат из изолятора'), tStr('В ИЗОЛЯТОРЕ никого нет — возвращать нечего'));
			return;
		}

		writeDataFile(data);

		const synced = syncLabor(data);
		if (synced) self.logger.info('[radio-for-me] библиотека синхронизирована: изменений ' + synced);

		let summary = tStr('Возвращено в прежние категории: ') + restored + '.';
		if (synced) summary += tStr(' Библиотека обновлена: изменений ') + synced + '.';
		summary += tStr(' Если какая-то снова мертва, следующая проверка вернёт её в ИЗОЛЯТОР.');
		self.commandRouter.pushToastMessage('success', tStr('Возврат из изолятора'), summary, null, 86400000);
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Возврат из изолятора'), tStr('Ошибка: ') + e.message);
	}
};

// === Удаление дубликатов ===
// Сравнение по streamKey (без схемы http/https и без учёта регистра):
// для каждой группы остаётся ПЕРВАЯ (старая) запись — с ней остаются
// привязки категории и логотипа (v2.0.46). Уникальные резервные потоки
// поздних дублей переносятся в выжившую запись вместе с карантинными
// пометками, после чего записи данных дублей вычищаются штатным
// purgeStationData. ИЗОЛЯТОР — обычная категория, её станции участвуют
// на общих основаниях. Ничего по подстрокам не ищем — в тройняшки-FLAC
// не путаемся.

RadioForMe.prototype.removeDuplicates = function () {
	const self = this;
	try {
		let current = [];
		try {
			const arr = JSON.parse(fs.readFileSync(FAVOURITES_FILE, 'utf8'));
			if (Array.isArray(arr)) current = arr;
		} catch (e) {}

		if (!current.length) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Список «МОИ РАДИО» пуст — чистить нечего'));
			return;
		}

		// Группы по любому адресу: выживший — первая запись группы
		const groups = {};
		const keepIdx = new Set();
		for (let i = 0; i < current.length; i++) {
			const s = current[i];
			if (!s || !s.uri) { keepIdx.add(i); continue; }
			const uris = [s.uri].concat(Array.isArray(s.alternates) ? s.alternates : []);
			let key = null;
			for (const u of uris) {
				const k = self.streamKey(u);
				if (k && groups[k]) { key = k; break; }
			}
			if (!key) {
				key = self.streamKey(s.uri);
				groups[key] = { survivor: i, donors: [] };
				keepIdx.add(i); // v2.0.47: выживший остаётся в списке
			} else {
				groups[key].donors.push(i);
			}
		}
		const out = current.filter(function (s, i) { return keepIdx.has(i); });
		const removed = current.length - out.length;

		// v2.0.47: страховка — из непустого списка не выжил ни один кандидат:
		// операция прерывается, файл не трогается
		if (removed && !out.length) {
			self.commandRouter.pushToastMessage('error', tStr('Удаление дубликатов'),
				tStr('Противоаварийный стоп: ни одна запись не выжила — список не изменён'));
			return;
		}

		let transferred = 0;
		if (removed) {
			const data = readDataFile();
			// записи данных: по точному uri и по streamKey любого адреса
			const exactMap = {};
			const keyMap = {};
			for (const r of data.stations) {
				if (!r || !r.uri) continue;
				const uris = [String(r.uri).trim()].concat(Array.isArray(r.alternates) ? r.alternates : []);
				for (const u of uris) {
					const t = String(u).trim();
					if (t && exactMap[t] === undefined) exactMap[t] = r;
					const k = self.streamKey(t);
					if (k && keyMap[k] === undefined) keyMap[k] = r;
				}
			}
			const recOf = function (e) {
				return exactMap[String(e.uri).trim()] || keyMap[self.streamKey(e.uri)] || null;
			};
			for (const key of Object.keys(groups)) {
				const g = groups[key];
				if (!g.donors.length) continue;
				const surv = current[g.survivor];
				const survRec = recOf(surv);
				if (!survRec) continue;
				const survKeys = new Set();
				const survUris = [surv.uri].concat(Array.isArray(surv.alternates) ? surv.alternates : []);
				for (const u of survUris) survKeys.add(self.streamKey(u));
				if (Array.isArray(survRec.alternates)) for (const a of survRec.alternates) survKeys.add(self.streamKey(a));
				if (!survRec.deadStreams || typeof survRec.deadStreams !== 'object') survRec.deadStreams = {};
				for (const di of g.donors) {
					const donor = current[di];
					if (!donor || !donor.uri) continue;
					const donorRec = recOf(donor);
					if (donorRec && donorRec !== survRec) {
						// привязки, которых у выжившего нет
						if (!survRec.category && donorRec.category) survRec.category = donorRec.category;
						if (!survRec.logo && donorRec.logo) survRec.logo = donorRec.logo;
						if (!survRec.catlogo && donorRec.catlogo) survRec.catlogo = donorRec.catlogo;
					}
					// уникальные потоки донора — в выжившего (с пометками карантина)
					const dUris = [donor.uri].concat(Array.isArray(donor.alternates) ? donor.alternates : []);
					for (const u of dUris) {
						const t = String(u).trim();
						const k = self.streamKey(t);
						if (!k || survKeys.has(k)) continue;
						survKeys.add(k);
						if (!Array.isArray(survRec.alternates)) survRec.alternates = [];
						survRec.alternates.push(t);
						transferred++;
						const mark = donorRec && donorRec.deadStreams && donorRec.deadStreams[t];
						if (mark) survRec.deadStreams[t] = mark;
					}
				}
			}
			writeDataFile(data);
			// доноры вычищаются штатно: записи данных, логотипы, привязки
			const purgeUris = [];
			for (const key of Object.keys(groups)) {
				for (const di of groups[key].donors) {
					const d = current[di];
					if (d && d.uri) purgeUris.push(String(d.uri).trim());
				}
			}
			if (purgeUris.length) {
				try { self.purgeStationData(purgeUris); } catch (e) {
					self.logger.error('[radio-for-me] purgeStationData: ' + e.message);
				}
			}
		}

		fs.writeFileSync(FAVOURITES_FILE + '.dedup.bak', JSON.stringify(current, null, 2) + '\n');
		const tmp = FAVOURITES_FILE + '.tmp';
		fs.writeFileSync(tmp, JSON.stringify(out, null, 2) + '\n');
		fs.renameSync(tmp, FAVOURITES_FILE);
		self.saveNativeSnapshot();

		if (removed) {
			self.commandRouter.pushToastMessage('success', tStr('Удаление дубликатов'),
				tStr('Было: ') + current.length + tStr('. Удалено дублей: ') + removed + tStr('. Осталось: ') + out.length +
				(transferred ? tStr('. Резервов перенесено: ') + transferred : ''), null, 86400000);
		} else {
			self.commandRouter.pushToastMessage('success', tStr('Удаление дубликатов'),
				tStr('Дубликатов не найдено — все ') + out.length + tStr(' станций уникальны'), null, 86400000);
		}
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Ошибка: ') + e.message);
	}
};

// === Экспорт списка и архива логотипов ===
// Список пишется в формате, который сам импортер принимает на вход:
// {format, version, categories, stations} — туда-обратно без потерь.
// Станции из ИЗОЛЯТОРА экспортируются как есть, со своей категорией —
// при восстановлении из бэкапа они вернутся туда же, в ИЗОЛЯТОР.
// Заодно собирается ZIP: папка images радио-библиотеки плюс stations.json и spb.json.

// ---------- Импорт с носителя (v1.6) ----------

// Ищем плейлисты и экспорты: домашняя папка, папка плагина, /data/INTERNAL
// и флешки (/mnt, два уровня вглубь). Тип определяем по содержимому —
// имя файла не важно, albumart.json тоже подойдёт
RadioForMe.prototype.scanImportFiles = function () {
	const out = [];
	const dirs = ['/home/volumio', __dirname, '/data/INTERNAL'];
	try {
		for (const d of fs.readdirSync('/mnt')) {
			const p = path.join('/mnt', d);
			dirs.push(p);
			try {
				for (const f of fs.readdirSync(p)) {
					const q = path.join(p, f);
					try { if (fs.statSync(q).isDirectory()) dirs.push(q); } catch (e) {}
				}
			} catch (e) {}
		}
	} catch (e) {}
	const skipNames = ['config.json', 'stations.json', 'stations-data.json', 'spb.json', 'uiconfig.json', 'package.json'];
	const seen = {};
	for (const dir of dirs) {
		let entries = [];
		try { entries = fs.readdirSync(dir); } catch (e) { continue; }
		for (const f of entries) {
			if (String(f)[0] === '.') continue;
			const low = String(f).toLowerCase();
			if (!/\.(m3u|m3u8|json)$/.test(low)) continue;
			if (/\.(bak|pre-import|tmp|dedup)$/.test(low)) continue;
			if (skipNames.indexOf(low) !== -1) continue;
			const full = path.join(dir, f);
			if (seen[full]) continue;
			seen[full] = true;
			let size = 0;
			try { size = fs.statSync(full).size; } catch (e) { continue; }
			if (size > 10 * 1024 * 1024) continue;
			let head = '';
			try {
				const fd = fs.openSync(full, 'r');
				const buf = Buffer.alloc(Math.min(size, 4096));
				fs.readSync(fd, buf, 0, buf.length, 0);
				fs.closeSync(fd);
				head = buf.toString('utf8');
			} catch (e) { continue; }
			let type = '';
			if (head.slice(0, 2) === 'PK') continue; // архив — восстановление отдельной кнопкой
			if (/#EXTM3U|#EXTINF/i.test(head)) type = tStr('плейлист M3U');
			else {
				let j = null;
				try { j = JSON.parse(fs.readFileSync(full, 'utf8')); } catch (e) {}
				if (j && j.format === 'radio-importer-data') type = tStr('наш экспорт (категории применятся сами)');
				else if (j) type = tStr('JSON (неизвестный формат)');
				else if (/https?:\/\//i.test(head)) type = tStr('список ссылок');
				else continue;
			}
			out.push({ path: full, label: f + ' — ' + type + ' — ' + Math.round(size / 1024) + tStr(' КБ') });
		}
	}
	out.sort(function (a, b) { return a.path < b.path ? -1 : 1; });
	return out.slice(0, 50);
};

// Импорт выбранного файла: читаем и отдаём в общий конвейер savePlaylist.
// Путь ограничен /mnt, /data, /home и папкой плагина
RadioForMe.prototype.importFileSave = function (payload) {
	const self = this;
	const defer = libQ.defer();
	try {
		const p = String(self.plainValue(payload && payload.import_file) || '').trim();
		if (!p) { self.toast('error', tStr('Файл не выбран')); defer.resolve({}); return defer.promise; }
		const okRoot = ['/mnt/', '/data/', '/home/'];
		const allowed = okRoot.some(function (r) { return p.indexOf(r) === 0; }) || p.indexOf(__dirname) === 0;
		if (!allowed) { self.toast('error', tStr('Недопустимый путь файла')); defer.resolve({}); return defer.promise; }
		let buf;
		try { buf = fs.readFileSync(p); } catch (e) {
			self.toast('error', tStr('Файл не читается: ') + e.message);
			defer.resolve({});
			return defer.promise;
		}
		if (buf.slice(0, 2).toString('latin1') === 'PK') {
			self.toast('info', tStr('Это архив библиотеки — используйте кнопку «Восстановить» в секции «Восстановление из архива»'));
			defer.resolve({});
			return defer.promise;
		}
		const content = buf.toString('utf8').trim();
		if (!content) { self.toast('error', tStr('Файл пустой')); defer.resolve({}); return defer.promise; }
		if (content.indexOf('#RFM-DATA:') !== -1) {
			self.toast('info', tStr('Найден плейлист нашего формата — категории и логотипы применятся автоматически'));
		}
		self.logger.info('[radio-for-me] импорт с носителя: ' + p);
		self.savePlaylist({ playlist_content: content });
		defer.resolve({});
	} catch (e) {
		self.logger.error('[radio-for-me] importFileSave: ' + e.stack);
		self.toast('error', tStr('Ошибка импорта файла'));
		defer.reject(e);
	}
	return defer.promise;
};

RadioForMe.prototype.exportList = function () {
	const self = this;
	try {
		let current = [];
		try {
			const arr = JSON.parse(fs.readFileSync(FAVOURITES_FILE, 'utf8'));
			if (Array.isArray(arr)) current = arr;
		} catch (e) {}

		if (!current.length) {
			self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Список «МОИ РАДИО» пуст — экспортировать нечего'));
			return;
		}

		// Расширенные данные: категории, логотипы и резервы по любому uri группы
		const extended = readDataFile();
		// v2.0.9: библиотека — для categoryOf и картинок категорий
		const lib = self.loadData();

		const byUri = {};
		for (const s of extended.stations) {
			if (!s || !s.uri) continue;
			byUri[String(s.uri).trim()] = s;
			if (Array.isArray(s.alternates)) {
				for (const a of s.alternates) byUri[String(a).trim()] = s;
			}
		}
		// v2.0.9: категория экспорта — та же цепочка, что и в интерфейсе:
		// categoryOf(uri, lib): ИЗОЛЯТОР из библиотеки, затем ручные назначения
		// (config.json, ключи cat_<hash>), затем карта и записи библиотеки;
		// запасной источник — stations-data.json (категория из импорта)
		const idToLabel = {};
		(lib.categories || []).forEach(function (c) { if (c && c.id) idToLabel[String(c.id)] = String(c.label || c.id); });
		const imgByLabel = {};
		for (const c of extended.categories) {
			if (c && c.label && (c.image || c.catlogo)) imgByLabel[String(c.label)] = c.image || c.catlogo;
		}
		(lib.categories || []).forEach(function (c) {
			if (!c || !c.id || imgByLabel[String(c.label || c.id)]) return;
			const imgs = (lib.catImages && typeof lib.catImages === 'object') ? lib.catImages : {};
			const f = imgs[String(c.id)];
			if (f) {
				const clean = String(f).trim().replace(/[^a-zA-Z0-9._-]/g, '');
				if (clean && clean.indexOf('.') !== -1) imgByLabel[String(c.label || c.id)] = '/albumart?sourceicon=music_service/radio-for-me/images/' + clean;
			}
		});
		const catOfStation = function (uri, ext) {
			const cid = self.categoryOf(uri, lib) || '';
			let label = '';
			if (cid === QUARANTINE_CAT_ID) label = QUARANTINE_CAT;
			else if (cid) label = idToLabel[cid] || cid;
			return label || (ext.category || '');
		};

		const usedCats = [];
		const usedCatsSet = {};
		const stations = current.map(function (s) {
			const uri = String(s.uri).trim();
			const ext = byUri[uri] || {};
			const primary = ext.uri || uri; // текущий адрес может быть резервом — экспортируем первичный
			const rec = {
				name: s.name || s.title || primary,
				uri: primary,
				category: catOfStation(uri, ext) // v2.0.9: полная цепочка categoryOf
			};
			if (Array.isArray(ext.alternates) && ext.alternates.length) rec.alternates = ext.alternates;
			if (ext.logo) rec.logo = ext.logo;
			if (ext.origCategory) rec.origCategory = ext.origCategory;
			if (ext.origLabCat) rec.origLabCat = ext.origLabCat;
			if (ext.quarantinedAt) rec.quarantinedAt = ext.quarantinedAt;
			if (typeof ext.attempts === 'number') rec.attempts = ext.attempts;
			if (rec.category && !usedCatsSet[rec.category]) {
				usedCatsSet[rec.category] = true;
				const c = { id: rec.category, label: rec.category };
				if (imgByLabel[rec.category]) c.image = imgByLabel[rec.category]; // v2.0.9: картинки из библиотеки и stations-data
				usedCats.push(c);
			}
			return rec;
		});

		let quarCount = 0;
		for (const r of stations) {
			if (r.category === QUARANTINE_CAT) quarCount++;
		}

		const payload = {
			format: 'radio-importer-data',
			version: 1,
			categories: usedCats,
			stations: stations
		};
		fs.writeFileSync(EXPORT_FILE, JSON.stringify(payload, null, 2) + '\n');
		// v1.6: рядом с JSON — плейлист M3U со стандартными атрибутами
		try {
			fs.writeFileSync(M3U_FILE, buildM3uExport(self, current, extended, self.loadData()));
		} catch (eM3u) {
			self.logger.error('[radio-for-me] exportM3u: ' + eM3u.message);
		}

		self.mergeConfigValues({ export_url: EXPORT_URL, archive_url: ARCHIVE_URL });

		// Архив логотипов: важная часть, но не повод ронять экспорт списка
		let archiveNote = '';
		try {
			const arch = createImagesArchive(self.activeConfigPath());
			if (arch) {
				archiveNote = tStr('. Архив логотипов: ') + arch.count + tStr(' файлов, ') + Math.round(arch.size / 1024) + ' КБ' + ((arch.usbCopied || arch.usbFailed) ? tStr('. Копия архива на флешках: записано ') + arch.usbCopied + (arch.usbFailed ? tStr(', не удалось: ') + arch.usbFailed : '') : '');
			} else {
				archiveNote = tStr('. Архив логотипов не создан: папка images не найдена');
			}
		} catch (e) {
			self.logger.error('[radio-for-me] ошибка создания архива: ' + e.message);
			archiveNote = tStr('. Архив логотипов не создан (подробности в журнале)');
		}

		self.commandRouter.pushToastMessage('success', tStr('Экспорт готов'),
			tStr('Станций: ') + stations.length + (quarCount ? tStr(' (в ИЗОЛЯТОРЕ: ') + quarCount + ')' : '') +
			tStr(', категорий: ') + usedCats.length + archiveNote +
			tStr('. Ссылки — в полях секции «Экспорт» (обновите страницу, если поля пустые)'),
			null, 86400000);
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Импорт радио'), tStr('Ошибка: ') + e.message);
	}
};

// === Восстановление радио-библиотеки из архива ===
// v1.7.11: секция «Восстановление из архива» — источник выбирается в выпадающем
// списке. Источники: настоящие USB-носители (по /proc/mounts) и папки Volumio,
// в списке — только те, где найден «свой» ZIP (манифест), с датами снимков.
// Кнопка «Поиск» пересканирует и обновляет настройки. png копируются из корня
// выбранного USB-источника (существующие имена не заменяются).
// Итоги экспорта и восстановления — в restore-report.txt в папке плагина.

RadioForMe.prototype.usbMountDirs = function () {
    const out = [];
    const seen = {};
    try {
        const rows = fs.readFileSync('/proc/mounts', 'utf8').split('\n');
        for (const row of rows) {
            const parts = String(row).trim().split(/\s+/);
            if (parts.length < 3) continue;
            const dev = parts[0];
            const mp = parts[1];
            if (!/^\/dev\/sd[a-z]+[0-9]+$/.test(dev)) continue;
            if (mp !== '/media' && String(mp).indexOf('/media/') !== 0 &&
                mp !== '/mnt' && String(mp).indexOf('/mnt/') !== 0) continue;
            if (seen[mp]) continue;
            seen[mp] = true;
            out.push(mp);
        }
    } catch (e) {}
    return out;
};

// v1.7.11: лёгкий читатель манифеста — EOCD и центральный каталог ZIP,
// сам архив целиком не читается. Возвращает {ok, created} или null.
function readZipManifestFile(fullPath) {
    let fd = null;
    try {
        const size = fs.statSync(fullPath).size;
        if (size < 200 || size > MAX_ZIP_FILE_BYTES) return null;
        fd = fs.openSync(fullPath, 'r');
        const tailLen = Math.min(size, 65557);
        const tail = Buffer.alloc(tailLen);
        fs.readSync(fd, tail, 0, tailLen, size - tailLen);
        let eocd = -1;
        for (let i = tail.length - 22; i >= 0; i--) {
            if (tail[i] === 0x50 && tail[i + 1] === 0x4b && tail[i + 2] === 0x05 && tail[i + 3] === 0x06) { eocd = i; break; }
        }
        if (eocd < 0) return null;
        const cdSize = tail.readUInt32LE(eocd + 12);
        const cdOff = tail.readUInt32LE(eocd + 16);
        if (!cdSize || cdOff + cdSize > size || cdSize > 10485760) return null;
        const cd = Buffer.alloc(cdSize);
        fs.readSync(fd, cd, 0, cdSize, cdOff);
        let pos = 0;
        while (pos + 46 <= cd.length) {
            if (cd.readUInt32LE(pos) !== 0x02014b50) break;
            const method = cd.readUInt16LE(pos + 10);
            const compSize = cd.readUInt32LE(pos + 20);
            const nameLen = cd.readUInt16LE(pos + 28);
            const extraLen = cd.readUInt16LE(pos + 30);
            const commLen = cd.readUInt16LE(pos + 32);
            const lho = cd.readUInt32LE(pos + 42);
            const name = cd.toString('utf8', pos + 46, pos + 46 + nameLen);
            if (name === 'manifest.json') {
                const crc = cd.readUInt32LE(pos + 16);
                const uncompSize = cd.readUInt32LE(pos + 24);
                if (compSize > MAX_ZIP_MANIFEST_BYTES || uncompSize > MAX_ZIP_MANIFEST_BYTES) return null;
                const lh = Buffer.alloc(30);
                fs.readSync(fd, lh, 0, 30, lho);
                if (lh.readUInt32LE(0) !== 0x04034b50) return null;
                const dataOff = lho + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
                const data = Buffer.alloc(compSize);
                if (compSize > 0) fs.readSync(fd, data, 0, compSize, dataOff);
                let raw = data;
                if (method === 8) {
                    try {
                        raw = zlib.inflateRawSync(data, { maxOutputLength: MAX_ZIP_MANIFEST_BYTES });
                    } catch (eI) { return null; }
                } else if (method !== 0) return null;
                if (raw.length !== uncompSize || crc32(raw) !== (crc >>> 0)) return null;
                try {
                    const man = JSON.parse(raw.toString('utf8'));
                    if (man && man.format === 'radio-for-me-archive') {
                        return { ok: true, created: man.created ? new Date(man.created).getTime() : 0 };
                    }
                } catch (e2) {}
                return { ok: false, created: 0 };
            }
            pos += 46 + nameLen + extraLen + commLen;
        }
        return null;
    } catch (e) {
        return null;
    } finally {
        if (fd !== null) { try { fs.closeSync(fd); } catch (e) {} }
    }
}

// читает manifest.json из буфера (для совместимости с прежними вызовами)
function readZipManifest(buf) {
    try {
        const entries = readZipEntries(buf);
        if (!entries) return null;
        for (const e of entries) {
            if (e.name !== 'manifest.json') continue;
            try {
                const man = JSON.parse(e.data.toString('utf8'));
                if (man && man.format === 'radio-for-me-archive') {
                    return { ok: true, created: man.created ? new Date(man.created).getTime() : 0 };
                }
                return { ok: false, created: 0 };
            } catch (e2) {
                return { ok: false, created: 0 };
            }
        }
    } catch (e) {}
    return { ok: false, created: 0 };
}

// Дд.ММ чч:мм для подписей источников
RadioForMe.prototype.fmtDate = function (ts) {
    try {
        const d = new Date(ts);
        const p = function (x) { return (x < 10 ? '0' : '') + x; };
        return p(d.getDate()) + '.' + p(d.getMonth() + 1) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
};

// Скан папки: «свои» ZIP, самый свежий по манифесту
RadioForMe.prototype.scanDirArchives = function (dir) {
    const res = { count: 0, best: null, bestDate: -1 };
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return res; }
    for (let i = 0; i < names.length; i++) {
        const f = names[i];
        if (String(f).toLowerCase().slice(-4) !== '.zip') continue;
        const full = path.join(dir, f);
        let st = null;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isFile() || st.size <= 22) continue;
        let man = null;
        try { man = readZipManifestFile(full); } catch (e) { man = null; }
        if (!man || !man.ok) continue;
        res.count++;
        if (man.created > res.bestDate) { res.bestDate = man.created; res.best = full; }
    }
    return res;
};

// Список источников с архивами: USB-носители + папки Volumio
RadioForMe.prototype.scanArchiveSources = function () {
    const out = [];
    const usbs = this.usbMountDirs();
    for (let i = 0; i < usbs.length; i++) {
        const d = usbs[i];
        const r = this.scanDirArchives(d);
        if (!r.best) continue;
        let label = path.basename(d) + tStr(' — архив от ') + this.fmtDate(r.bestDate);
        if (r.count > 1) label = path.basename(d) + tStr(' — архивов: ') + r.count + tStr(', свежий от ') + this.fmtDate(r.bestDate);
        out.push({ id: 'usb|' + d, kind: 'usb', dir: d, label: label, file: r.best, created: r.bestDate, count: r.count });
    }
    const vols = [['/home/volumio', 'Volumio (/home/volumio)'], [__dirname, tStr('Volumio (папка плагина)')]];
    for (let j = 0; j < vols.length; j++) {
        const r = this.scanDirArchives(vols[j][0]);
        if (!r.best) continue;
        let label = vols[j][1] + tStr(' — архив от ') + this.fmtDate(r.bestDate);
        if (r.count > 1) label = vols[j][1] + tStr(' — архивов: ') + r.count + tStr(', свежий от ') + this.fmtDate(r.bestDate);
        out.push({ id: 'vol|' + vols[j][0], kind: 'volumio', dir: vols[j][0], label: label, file: r.best, created: r.bestDate, count: r.count });
    }
    return out;
};

// v1.7.11: кнопка «Поиск» — пересканировать носители и обновить настройки
RadioForMe.prototype.rescanArchiveSources = function () {
    const self = this;
    const defer = libQ.defer();
    try {
        const n = self.scanArchiveSources().length;
        let refreshed = false;
        try {
            if (typeof self.commandRouter.refreshUIConfiguration === 'function') {
                self.commandRouter.refreshUIConfiguration();
                refreshed = true;
            }
        } catch (eR) {}
        self.toast('success', tStr('Поиск завершён: источников с архивами — ') + n + tStr('. Обновите страницу (F5), чтобы новые источники появились в списке'));
        self.logger.info('[radio-for-me] Поиск источников: найдено ' + n);
        defer.resolve({});
    } catch (e) {
        self.logger.error('[radio-for-me] rescanArchiveSources: ' + e.stack);
        self.toast('error', tStr('Ошибка поиска источников'));
        defer.reject(e);
    }
    return defer.promise;
};

// png из корня одного носителя -> images/, существующие имена пропускаем
RadioForMe.prototype.copyPngFromDir = function (dir) {
    let copied = 0, skipped = 0;
    try { fs.mkdirSync(IMAGES_DIR, { recursive: true }); } catch (e) {}
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return { copied: copied, skipped: skipped }; }
    for (let i = 0; i < names.length; i++) {
        const n = names[i];
        if (String(n).toLowerCase().slice(-4) !== '.png') continue;
        const srcFile = path.join(dir, n);
        try { if (!fs.statSync(srcFile).isFile()) continue; } catch (e) { continue; }
        const dest = path.join(IMAGES_DIR, n);
        try {
            if (fs.existsSync(dest)) { skipped++; continue; }
            // v1.7.10: записываем содержимым — FAT/exFAT не держит метаданные
            fs.writeFileSync(dest, fs.readFileSync(srcFile));
            copied++;
            this.logger.info('[radio-for-me] png с носителя скопирован: ' + n);
        } catch (e) {}
    }
    return { copied: copied, skipped: skipped };
};

RadioForMe.prototype.restoreLibrary = function (payload) {
    const self = this;
		const defer = libQ.defer();
    try {
        const sources = self.scanArchiveSources();
        let sel = '';
        try {
            if (payload && payload.rl_restore_source !== undefined) sel = String(self.plainValue(payload.rl_restore_source) || '');
        } catch (eP) {}
        if (!sel) {
            try { sel = String(self.readConfig().restore_source_id || ''); } catch (eC) {}
        }
        let pick = null;
        for (let i = 0; i < sources.length; i++) {
            if (sources[i].id === sel) { pick = sources[i]; break; }
        }

        if (!pick) {
            let msg;
            if (sel) msg = tStr('Выбранный источник недоступен: носитель выдернут или архив удалён. Нажмите «Поиск» и выберите источник заново');
            else if (sources.length) msg = tStr('Выберите источник архива в выпадающем списке и нажмите «Восстановить»');
            else msg = tStr('Наш архив не найден: вставьте USB-носитель с архивом и нажмите «Поиск»');
            self.toast('error', msg);
            try {
                fs.appendFileSync(path.join(__dirname, 'restore-report.txt'),
                    '=== Восстановление ' + new Date().toISOString() + ' ===\nОтказ: ' + msg + '\n\n');
            } catch (eRep) {}
            defer.resolve();
            return defer.promise;
        }

        // png из корня выбранного носителя (только USB-источники)
        let pngNote = '';
        if (pick.kind === 'usb') {
            try {
                const r = self.copyPngFromDir(pick.dir);
                if (r.copied || r.skipped) pngNote = ' Логотипов с носителя: скопировано ' + r.copied + ', пропущено ' + r.skipped + '.';
            } catch (ePng) {
                self.logger.error('[radio-for-me] copyPngFromDir: ' + ePng.message);
            }
        }

        // запоминаем выбор источника для следующих открытий настроек
        try {
            const f = self.commandRouter.pluginManager.getConfigurationFile(self.context, 'config.json');
            let cfg = {};
            try { cfg = JSON.parse(fs.readFileSync(f, 'utf8') || '{}'); } catch (e) {}
            cfg.restore_source_id = pick.id;
            mirrorWrite(f, JSON.stringify(cfg, null, 2) + '\n');
        } catch (eCfg) {}

        // v1.7.11: отчёт в restore-report.txt
        try {
            const lines = [];
            lines.push('=== Восстановление ' + new Date().toISOString() + ' ===');
            lines.push('Источник: ' + pick.label);
            lines.push('Архив: ' + pick.file + ' (создан ' + new Date(pick.created).toISOString() + ', своих архивов в источнике: ' + pick.count + ')');
            if (pngNote) lines.push(pngNote.trim());
            lines.push('');
            fs.appendFileSync(path.join(__dirname, 'restore-report.txt'), lines.join('\n') + '\n');
        } catch (eRep) {}

        self.doRestore(pick.file, pngNote);
    } catch (e) {
        self.commandRouter.pushToastMessage('error', tStr('Восстановление'), tStr('Ошибка: ') + e.message);
    }
		defer.resolve();
		return defer.promise;

};





// Общая распаковка: путь к ZIP → логотипы в images, данные в корень библиотеки
RadioForMe.prototype.doRestore = function (zipPath, pngNote) {
	const self = this;
	try {
		let zst = null;
		try { zst = fs.statSync(zipPath); } catch (eStat) {}
		if (zst && zst.size > MAX_ZIP_FILE_BYTES) {
			self.commandRouter.pushToastMessage('error', tStr('Восстановление'),
				tStr('Архив слишком большой — восстановление отменено') +
				tStr(' (максимум ') + Math.round(MAX_ZIP_FILE_BYTES / 1024 / 1024) + tStr(' МБ)'), null, 86400000);
			return;
		}
		const buf = fs.readFileSync(zipPath);
		const entries = readZipEntries(buf);
		if (!entries || !entries.length) {
			self.commandRouter.pushToastMessage('error', tStr('Восстановление'),
				tStr('Файл ') + zipPath + tStr(' не читается как ZIP (повреждён или нестандартный)'), null, 86400000);
			return;
		}

		const imagesDir = IMAGES_DIR;
		fs.mkdirSync(imagesDir, { recursive: true });

		let imgs = 0, jsons = 0, skipped = 0, nativeRestored = false, freshNote = '';

		// v1.5.1: контроль свежести. Если архив старее текущих файлов данных —
		// предупреждаем в тосте: молча затирать свежие данные нельзя
		for (const e of entries) {
			if (e.name !== 'manifest.json') continue;
			try {
				const man = JSON.parse(e.data.toString('utf8'));
				if (man && man.created) {
					const archDate = new Date(man.created).getTime();
					let cur = 0;
					for (const f of [STATIONS_FILE, DATA_FILE]) {
						try { const mt = fs.statSync(f).mtimeMs; if (mt > cur) cur = mt; } catch (e2) {}
					}
					if (cur && archDate < cur) {
						freshNote = tStr(' ВНИМАНИЕ: архив старее текущих данных (архив от ') +
							new Date(archDate).toLocaleString('ru-RU') + ').';
					}
				}
			} catch (e2) {}
			break;
		}

		for (const e of entries) {
			// Безопасность: принимаем только имена из белого списка, никаких путей наружу
			if (e.method !== 0) { skipped++; continue; }
			if (/^images\/[^/\\]+$/.test(e.name)) {
				const fileName = e.name.slice('images/'.length);
				fs.writeFileSync(path.join(imagesDir, fileName), e.data);
				imgs++;
			} else if (['stations.json', 'spb.json', 'stations-data.json', 'config.json', 'export-my-radio.json', 'manifest.json'].indexOf(e.name) !== -1) {
				// v2.0.48: config.json пишем в активный конфиг Volumio
				const dest = (e.name === 'config.json') ? self.activeConfigPath() : (e.name === 'manifest.json') ? path.join(__dirname, 'archive-manifest.json') : path.join(__dirname, e.name);
				try {
					if (fs.existsSync(dest)) fs.writeFileSync(dest + '.bak', fs.readFileSync(dest));
				} catch (e2) {}
				fs.writeFileSync(dest, e.data);
				if (e.name === 'config.json') {
					try { self.config = JSON.parse(e.data.toString('utf8')); } catch (e3) {}
				}
				jsons++;
			} else if (e.name === 'native-my-web-radio.json') {
				// v1.5.1: нативный список «МОИ РАДИО» — та самая причина
				// «восстановил, а станций нет». Пишем атомарно: tmp -> rename
				try {
					if (fs.existsSync(FAVOURITES_FILE)) fs.writeFileSync(FAVOURITES_FILE + '.bak', fs.readFileSync(FAVOURITES_FILE));
				} catch (e2) {}
				fs.writeFileSync(FAVOURITES_FILE + '.tmp', e.data);
				fs.renameSync(FAVOURITES_FILE + '.tmp', FAVOURITES_FILE);
				self.saveNativeSnapshot();
				jsons++;
				nativeRestored = true;
			} else {
				skipped++;
			}
		}

		scheduleMirror();

		if (!imgs && !jsons) {
			self.commandRouter.pushToastMessage('error', tStr('Восстановление'),
				tStr('В архиве не нашлось ни логотипов, ни файлов данных — это не тот ZIP'), null, 86400000);
			return;
		}

		self.commandRouter.pushToastMessage('success', tStr('Восстановление завершено'),
			tStr('Источник: ') + zipPath + tStr('. Логотипов записано: ') + imgs + tStr(', файлов данных: ') + jsons +
			(nativeRestored ? tStr(', нативный список «МОИ РАДИО» восстановлен') : '') +
			(skipped ? tStr(', пропущено посторонних записей: ') + skipped : '') +
			tStr('. Существовавшие файлы данных сохранены с суффиксом .bak.') +
			(nativeRestored ? tStr(' Список «МОИ РАДИО» обновится при следующем открытии раздела; если не обновился — перезапустите Volumio в секции «Обслуживание».') : '') +
			freshNote + (pngNote || ''),
			null, 86400000);
	} catch (e) {
		self.commandRouter.pushToastMessage('error', tStr('Восстановление'), tStr('Ошибка: ') + e.message);
	}
};

// === Сборка ZIP без внешних библиотек ===
// Внутрь кладём всю папку images радио-библиотеки плюс stations.json и spb.json —
// это полный снимок библиотеки: картинки без привязок, как мы выяснили, сами по себе мертвы.

function createImagesArchive(cfgPath) {
	const imagesDir = IMAGES_DIR;
	if (!fs.existsSync(imagesDir)) return null;

	const files = [];
	const names = fs.readdirSync(imagesDir);
	for (const n of names) {
		const full = path.join(imagesDir, n);
		try {
			if (!fs.statSync(full).isFile()) continue;
			files.push({ name: 'images/' + n, data: fs.readFileSync(full) });
		} catch (e) {}
	}

	// Файлы данных радио-библиотеки — если есть
	for (const j of ['stations.json', 'spb.json']) {
		const full = path.join(__dirname, j);
		try {
			if (fs.existsSync(full)) files.push({ name: j, data: fs.readFileSync(full) });
		} catch (e) {}
	}

	if (!files.length) return null;

	// v1.5.1: полный бэкап — расширенные данные (категории), настройки,
	// экспорт и нативный список «МОИ РАДИО». Без списка архив был бы
	// «библиотекой без пульта»: категории на месте, а станций в списке нет
	for (const j of ['stations-data.json', 'config.json', 'export-my-radio.json']) {
		// v2.0.48: config.json — активный конфиг Volumio
		const full = (j === 'config.json' && cfgPath) ? cfgPath : path.join(__dirname, j);
		try {
			if (fs.existsSync(full)) files.push({ name: j, data: fs.readFileSync(full) });
		} catch (e) {}
	}
	try {
		if (fs.existsSync(FAVOURITES_FILE)) {
			files.push({ name: 'native-my-web-radio.json', data: fs.readFileSync(FAVOURITES_FILE) });
		}
	} catch (e) {}

	// Манифест: дата, счётчики, версия формата — по нему doRestore
	// узнаёт «свой» архив и сравнивает свежесть с текущими данными
	const man = { format: 'radio-for-me-archive', version: 1, created: new Date().toISOString() };
	try {
		const labTmp = JSON.parse(fs.readFileSync(path.join(__dirname, 'stations.json'), 'utf8'));
		if (labTmp && Array.isArray(labTmp.stations)) man.stations = labTmp.stations.length;
	} catch (e) {}
	try { man.stationsData = (readDataFile().stations || []).length; } catch (e) {}
	files.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(man, null, 2), 'utf8') });

	fs.writeFileSync(ARCHIVE_FILE, makeZip(files));
	// v1.7.8: свежий архив сразу на все подключённые флешки —
	// скачивать по ссылке больше не нужно. На каждом носителе перезаписывается
	// только собственный radio-images-backup.zip, чужие файлы не трогаем
	// v1.7.9: архив — на настоящие USB-носители (по /proc/mounts), в корень
	let usbCopied = 0, usbFailed = 0;
	let usbList = [];
	try {
		const uDirs = RadioForMe.prototype.usbMountDirs();
		for (const d of uDirs) {
			try {
				// v1.7.10: содержимое без прав доступа и времён — FAT/exFAT их не держит,
				// и copyFileSync завершается EPERM; 18 МБ в памяти — приемлемо
				fs.writeFileSync(path.join(d, 'radio-images-backup.zip'), fs.readFileSync(ARCHIVE_FILE));
				usbCopied++;
				usbList.push(path.basename(d) + ' — записан');
			} catch (eU2) {
				usbFailed++;
				usbList.push(path.basename(d) + ' — не удалось: ' + eU2.message);
			}
		}
	} catch (eU) {}
	// v1.7.9: отчёт в restore-report.txt — тосты не нужно ловить
	try {
		const lines = [];
		lines.push('=== Экспорт ' + new Date().toISOString() + ' ===');
		lines.push('Архив: ' + ARCHIVE_FILE + ' (' + fs.statSync(ARCHIVE_FILE).size + ' байт, файлов: ' + files.length + ')');
		lines.push('USB-носители: ' + (usbList.length ? usbList.join('; ') : 'не найдено'));
		lines.push('');
		fs.appendFileSync(path.join(__dirname, 'restore-report.txt'), lines.join('\n') + '\n');
	} catch (eRep) {}
	return { count: files.length, size: fs.statSync(ARCHIVE_FILE).size, usbCopied: usbCopied, usbFailed: usbFailed };
}

// Минимальный корректный ZIP (метод store, без сжатия): локальные заголовки,
// центральный каталог и EOCD. PNG и так сжаты, повторное сжатие ничего не даст.
const MAX_ZIP_FILE_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4096;
const MAX_ZIP_ENTRY_UNCOMPRESSED = 16 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024;
const MAX_ZIP_MANIFEST_BYTES = 1024 * 1024;

let crcTable = null;

function crc32(buf) {
	if (!crcTable) {
		crcTable = new Int32Array(256);
		for (let n = 0; n < 256; n++) {
			let c = n;
			for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
			crcTable[n] = c;
		}
	}
	let crc = -1;
	for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ buf[i]) & 0xFF];
	return (crc ^ -1) >>> 0;
}

function makeZip(files) {
	const chunks = [];
	const central = [];
	let offset = 0;

	for (const f of files) {
		const nameBuf = Buffer.from(f.name, 'utf8');
		const crc = crc32(f.data);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);   // версия
		local.writeUInt16LE(0, 6);    // флаги
		local.writeUInt16LE(0, 8);    // метод: store
		local.writeUInt16LE(0, 10);   // время
		local.writeUInt16LE(0, 12);   // дата
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(f.data.length, 18);
		local.writeUInt32LE(f.data.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		local.writeUInt16LE(0, 28);
		chunks.push(local, nameBuf, f.data);

		const cd = Buffer.alloc(46);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE(20, 4);
		cd.writeUInt16LE(20, 6);
		cd.writeUInt16LE(0, 8);
		cd.writeUInt16LE(0, 10);
		cd.writeUInt16LE(0, 12);
		cd.writeUInt16LE(0, 14);
		cd.writeUInt32LE(crc, 16);
		cd.writeUInt32LE(f.data.length, 20);
		cd.writeUInt32LE(f.data.length, 24);
		cd.writeUInt16LE(nameBuf.length, 28);
		cd.writeUInt16LE(0, 30);
		cd.writeUInt16LE(0, 32);
		cd.writeUInt16LE(0, 34);
		cd.writeUInt16LE(0, 36);
		cd.writeUInt32LE(0, 38);
		cd.writeUInt32LE(offset, 42);
		central.push(Buffer.concat([cd, nameBuf]));

		offset += 30 + nameBuf.length + f.data.length;
	}

	const cdBuf = Buffer.concat(central);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(files.length, 8);
	eocd.writeUInt16LE(files.length, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);
	eocd.writeUInt16LE(0, 20);

	return Buffer.concat(chunks.concat([cdBuf, eocd]));
}

// Читатель нашего ZIP: находит EOCD с конца файла, идёт по центральному
// каталогу и вынимает данные каждой записи (метод store — без распаковки).
function readZipEntries(buf) {
	if (!buf || buf.length < 22 || buf.length > MAX_ZIP_FILE_BYTES) return null;
	let eocd = -1;
	const from = Math.max(0, buf.length - 65557);
	for (let i = buf.length - 22; i >= from; i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
	}
	if (eocd === -1) return null;

	const count = buf.readUInt16LE(eocd + 10);
	if (count < 1 || count > MAX_ZIP_ENTRIES) return null;

	let p = buf.readUInt32LE(eocd + 16);
	const entries = [];
	let totalUncompressed = 0;
	for (let i = 0; i < count; i++) {
		if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return null;
		const flags = buf.readUInt16LE(p + 8);
		const method = buf.readUInt16LE(p + 10);
		const crc = buf.readUInt32LE(p + 16);
		const compSize = buf.readUInt32LE(p + 20);
		const uncompSize = buf.readUInt32LE(p + 24);
		const nameLen = buf.readUInt16LE(p + 28);
		const extraLen = buf.readUInt16LE(p + 30);
		const commentLen = buf.readUInt16LE(p + 32);
		const localOff = buf.readUInt32LE(p + 42);
		const recEnd = p + 46 + nameLen + extraLen + commentLen;
		if (recEnd > buf.length || nameLen === 0) return null;
		if (flags & 1) return null; // шифрованные записи не поддерживаем
		if (uncompSize > MAX_ZIP_ENTRY_UNCOMPRESSED ||
			totalUncompressed + uncompSize > MAX_ZIP_TOTAL_UNCOMPRESSED) return null;
		const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');

		let data = Buffer.alloc(0);
		let extracted = false;
		if (method === 0 || method === 8) {
			if (localOff + 30 > buf.length) return null;
			if (buf.readUInt32LE(localOff) !== 0x04034b50) return null;
			const lMethod = buf.readUInt16LE(localOff + 8);
			if (lMethod !== method) return null;
			const lNameLen = buf.readUInt16LE(localOff + 26);
			const lExtraLen = buf.readUInt16LE(localOff + 28);
			const dataStart = localOff + 30 + lNameLen + lExtraLen;
			if (dataStart + compSize > buf.length) return null;
			const raw = buf.slice(dataStart, dataStart + compSize);
			if (method === 0) {
				if (compSize !== uncompSize) return null;
				data = raw;
			} else {
				// deflate: ограничиваем распакованный размер, чтобы ZIP-бомба
				// не съела память до проверки длины
				try {
					data = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ZIP_ENTRY_UNCOMPRESSED });
				} catch (eInfl) { return null; }
			}
			if (data.length !== uncompSize) return null;
			if (crc32(data) !== (crc >>> 0)) return null;
			totalUncompressed += data.length;
			extracted = true;
		}
		// удачно вынутые данные помечаем как store — doRestore их примет
		entries.push({ name: name, method: extracted ? 0 : method, data: data });
		p = recEnd;
	}
	return entries;
}

// === Вспомогательные функции ===

// Краткий список имён для плашек: первые пять, остальное — в журнале
function briefNames(names) {
	if (!names || !names.length) return '';
	return ' — ' + names.slice(0, 5).join('; ') + (names.length > 5 ? tStr(' и ещё ') + (names.length - 5) + tStr(' (полный список в журнале)') : '');
}

// Проверка списка станций: v2.0.40 каждый проход пробует ВСЕ адреса цепочки
// (не останавливаясь на первом ответе), повторные проходы — только молчавшие.
// До CHAIN_ATTEMPTS проходов с паузой CHAIN_PAUSE: разовые 403 и таймауты
// часто временные. В повторных проходах — браузерный User-Agent.
// Рабочий адрес — в item.uri (первичный в приоритете), при сработавшем
// резерве первичный сохраняется в item.primary. Мёртвые — в deadItems;
// вердикты адресов (ответил/молчал) отдаются через checkAll._lastAnswered
// и checkAll._lastSilent — их забирает checkExisting для карантина потоков

const CHAIN_ATTEMPTS = 3; // полных проходов по цепочке адресов станции
const CHAIN_PAUSE = 8000; // пауза между проходами, мс

function checkAll(items, limit, onProgress, done) {
	const alive = [];
	const deadItems = [];
	const deadNames = [];
	let index = 0;
	let finished = 0;
	let switched = 0;
	const answered = {};
	const silent = {};
	const itemUris = [];

	function finishOne() {
		if (finished !== items.length) return;
		for (let i = 0; i < items.length; i++) {
			const us = itemUris[i] || [];
			for (const uu of us) {
				if (answered[uu]) delete silent[uu];
				else silent[uu] = true;
			}
		}
		checkAll._lastAnswered = answered;
		checkAll._lastSilent = silent;
		done(alive, deadNames, switched, deadItems);
	}

	function next() {
		if (index >= items.length) return;
		const myIdx = index;
		const item = items[index++];
		const uris = [String(item.uri).trim()]
			.concat((item.alternates || []).map(function (a) { return String(a).trim(); }))
			.filter(function (u2, k2, arr2) { return u2 && arr2.indexOf(u2) === k2; });
		itemUris[myIdx] = uris;
		let attempt = 0;
		const hit = {};

		function runPass(u) {
			if (u >= uris.length) {
				// рабочий адрес: первичный в приоритете, иначе первый ответивший
				const okIdx = uris.findIndex(function (uu) { return hit[uu]; });
				if (okIdx !== -1) {
					finished++;
					if (okIdx > 0) {
						switched++;
						item.primary = uris[0];
					}
					item.uri = uris[okIdx];
					alive.push(item);
					if (onProgress) onProgress(finished, items.length, item.name || item.uri, true);
					next();
					finishOne();
					return;
				}
				// вся цепочка молчала в этом проходе: повторный проход с паузой
				attempt++;
				if (attempt < CHAIN_ATTEMPTS) {
					setTimeout(function () { runPass(0); }, CHAIN_PAUSE);
					return;
				}
				finished++;
				deadItems.push(item);
				deadNames.push(item.name || item.uri);
				if (onProgress) onProgress(finished, items.length, item.name || item.uri, false);
				next();
				finishOne();
				return;
			}
			// уже ответивший адрес в повторных проходах не пробуется
			if (hit[uris[u]]) { runPass(u + 1); return; }
			checkStream(uris[u], function (ok) {
				if (ok) { hit[uris[u]] = true; answered[uris[u]] = true; }
				runPass(u + 1);
			});
		}
		runPass(0);
	}

	for (let i = 0; i < limit; i++) next();
}

// Запись по любому адресу группы из stations-data.json (для merge-проверки)
function findRecordByUri(uri) {
	try {
		const d = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
		if (!d || !Array.isArray(d.stations)) return null;
		const want = String(uri).trim();
		for (const r of d.stations) {
			if (!r || !r.uri) continue;
			if (String(r.uri).trim() === want) return r;
			if (Array.isArray(r.alternates) && r.alternates.some(function (a) { return String(a).trim() === want; })) return r;
		}
	} catch (e) {}
	return null;
}

// Группировка резервных потоков: одинаковые категория и базовое имя
// (без пометки «резерв») — одна станция. Первый адрес становится основным.
// Уже собранные резервы входной записи сохраняются: группировка может
// вызываться поверх группировки (parseInput возвращает сгруппированный
// список), и предыдущий вызов нельзя терять.
// Поле origCategory (прежняя категория изоляторной записи) переносится
// в группу, чтобы изоляторная история не терялась при группировке
function groupAlternates(list) {
	const groups = [];
	const byKey = {};
	for (const s of list) {
		const base = String(s.name || s.title || '')
			.replace(/[—–-]\s*резерв.*$/i, '')
			.replace(/[,.\s]+$/, '').trim() || s.name || s.uri;
		const key = String(s.category || '') + '|' + base;
		if (!byKey[key]) {
			const g = { service: s.service || 'webradio', name: base, title: base, uri: s.uri };
			if (s.logo) g.logo = s.logo;
			if (s.category) g.category = s.category;
			if (s.catlogo) g.catlogo = s.catlogo;
			if (typeof s.origCategory === 'string') g.origCategory = s.origCategory;
			// резервы, уже собранные предыдущей группировкой, переносим в новую группу
			if (Array.isArray(s.alternates) && s.alternates.length) g.alternates = s.alternates.slice();
			byKey[key] = g;
			groups.push(g);
		} else {
			const g = byKey[key];
			if (s.uri !== g.uri && (!g.alternates || g.alternates.indexOf(s.uri) === -1)) {
				if (!g.alternates) g.alternates = [];
				g.alternates.push(s.uri);
			}
			// если у основного не было логотипа, а у резерва есть — забираем
			if (!g.logo && s.logo) g.logo = s.logo;
			if (!g.origCategory && typeof s.origCategory === 'string') g.origCategory = s.origCategory;
			// резервы из уже сгруппированной записи тоже вливаем, без повторов
			if (Array.isArray(s.alternates)) {
				for (const a of s.alternates) {
					if (a !== g.uri && (!g.alternates || g.alternates.indexOf(a) === -1)) {
						if (!g.alternates) g.alternates = [];
						g.alternates.push(a);
					}
				}
			}
		}
	}
	return groups;
}

// Проверка потока средствами Node: GET-запрос, до 8 секунд на ответ,
// переход по редиректам до трёх раз, один повтор при сбое.
// При повторе меняем User-Agent на браузерный: некоторые серверы отвечают
// 403 незнакомым клиентам, хотя плеер проходит свободно
function checkStream(uri, cb) {
	let attempt = 0;
	function run() {
		const ua = attempt === 0
			? 'VolumioRadio/1.0'
			: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
		follow(uri, 0, function (ok) {
			if (ok || attempt >= 1) return cb(ok);
			attempt++;
			setTimeout(run, 1500);
		}, ua);
	}
	run();
}

function follow(uri, depth, cb, ua) {
	let settled = false;
	let sniffTimer = null;
	function finish(ok) {
		if (settled) return;
		settled = true;
		if (sniffTimer) { clearTimeout(sniffTimer); sniffTimer = null; }
		cb(ok);
	}
	function looksLikeHtml(buf) {
		const s = buf.toString('utf8', 0, Math.min(buf.length, 512)).toLowerCase();
		return s.indexOf('<html') !== -1 || s.indexOf('<!doctype') !== -1 ||
			s.indexOf('<head') !== -1 || s.indexOf('<body') !== -1 || s.indexOf('<script') !== -1;
	}
	try {
		const mod = /^https:/i.test(uri) ? https : http;
		const req = mod.get(uri, { timeout: 8000, headers: { 'User-Agent': ua || 'VolumioRadio/1.0', 'Icy-MetaData': '1' } }, function (res) {
			res.on('error', function () { finish(false); });
			const code = res.statusCode || 0;
			const loc = res.headers.location;
			if ((code === 301 || code === 302 || code === 307 || code === 308) && loc && depth < 3) {
				res.resume();
				return follow(url.resolve(uri, loc), depth + 1, cb, ua);
			}
			const ct = String(res.headers['content-type'] || '').toLowerCase();
			const htmlType = /\btext\/html\b|\bapplication\/xhtml\+xml\b/.test(ct);
			const audioType = /^(audio|video)\//.test(ct) ||
				/application\/ogg|application\/octet-stream|binary\/octet-stream|mpegurl|audio\/x-scpls/.test(ct);
			const okCode = code === 200 || code === 206;
			if (!okCode || htmlType) { finish(false); res.destroy(); return; }
			if (audioType) { finish(true); res.destroy(); return; }

			// Текстовый или неизвестный Content-Type: смотрим первые байты,
			// чтобы отсечь HTML-заглушку/CAPTIVE-портал. Если за 3 секунды
			// данных нет — поток не считается живым.
			let sniff = Buffer.alloc(0);
			let sniffDone = false;
			const sniffFinish = function (ok) {
				if (sniffDone) return;
				sniffDone = true;
				if (sniffTimer) { clearTimeout(sniffTimer); sniffTimer = null; }
				finish(ok);
				res.destroy();
			};
			sniffTimer = setTimeout(function () { sniffFinish(false); }, 3000);
			res.on('data', function (c) {
				if (sniffDone) return;
				sniff = Buffer.concat([sniff, c]).slice(0, 512);
				if (looksLikeHtml(sniff)) { sniffFinish(false); return; }
				if (sniff.length >= 64) sniffFinish(true);
			});
			res.on('end', function () {
				if (sniffDone) return;
				sniffFinish(sniff.length > 0 && !looksLikeHtml(sniff));
			});
		});
		req.on('timeout', function () { req.destroy(); finish(false); });
		req.on('error', function () { finish(false); });
	} catch (e) {
		finish(false);
	}
}

// Приводим запись к нативному виду «МОИ РАДИО»: только service, name, title, uri
// (uri здесь — выбранный при проверке живой адрес)
function toNative(s) {
	return {
		service: s.service || 'webradio',
		name: s.name || s.title || s.uri,
		title: s.title || s.name || s.uri,
		uri: s.uri
	};
}

// Обогащение из радио-библиотеки: для каждого uri вычисляем cat_ + md5(uri),
// если в stations.json библиотеки есть логотип — проставляем путь к картинке
function enrichFromLibrary(items) {
	try {
		const lib = JSON.parse(fs.readFileSync(STATIONS_FILE, 'utf8'));
		const logos = lib.logos || {};
		for (const s of items) {
			if (!s.uri) continue;
			const key = 'cat_' + crypto.createHash('md5').update(s.uri).digest('hex');
			const file = logos[key];
			if (!file) continue;
			const full = path.join(IMAGES_DIR, file);
			if (fs.existsSync(full)) {
				s.logo = LIB_LOGO_BASE + file;
			}
		}
	} catch (e) {}
}

// Сохраняем расширенные данные (лого, категории, резервы) в stations-data.json.
// Ключ записи — первичный адрес; выбранный при проверке адрес хранится
// в поле active, резервы — в поле alternates
function saveExtended(items) {
	try {
		const dataFile = readDataFile();

		const byUri = {};
		for (const s of dataFile.stations) byUri[s.uri] = s;
		const cats = {};
		for (const c of dataFile.categories) cats[c.label || c] = c;

		for (const s of items) {
			if (!s.uri) continue;
			const primary = s.primary || s.uri;
			const rec = byUri[primary] || (byUri[primary] = { uri: primary, name: s.name });
			if (s.name) rec.name = s.name;
			if (s.logo) rec.logo = s.logo;
			if (Array.isArray(s.alternates) && s.alternates.length) rec.alternates = s.alternates;
			if (s.primary && s.uri !== s.primary) rec.active = s.uri;
			else if (s.primary) delete rec.active; // основной ожил — снимаем пометку
			if (s.category) {
				rec.category = s.category;
				if (!cats[s.category]) {
					const c = { label: s.category };
					if (s.catlogo) c.image = s.catlogo;
					dataFile.categories.push(c);
					cats[s.category] = c;
				} else if (s.catlogo && !cats[s.category].image) {
					cats[s.category].image = s.catlogo;
				}
			}
		}
		dataFile.stations = Object.keys(byUri).map(function (k) { return byUri[k]; });
		writeDataFile(dataFile);
	} catch (e) {}
}

// v1.6: сборка стандартного M3U с категориями (group-title), ссылками на
// логотипы (tvg-logo), локальными логотипами (rfm-logo) и маркером данных
// #RFM-DATA в первой строке — сторонние плееры читают её как комментарий
function buildM3uExport(self, current, extended, lib) {
	const byUri = {};
	for (const s of extended.stations) {
		if (!s || !s.uri) continue;
		byUri[String(s.uri).trim()] = s;
		if (Array.isArray(s.alternates)) {
			for (const a of s.alternates) byUri[String(a).trim()] = s;
		}
	}
	// v2.0.9: категория — той же цепочкой, что и в JSON-экспорте (categoryOf)
	const idToLabel = {};
	(lib.categories || []).forEach(function (c) { if (c && c.id) idToLabel[String(c.id)] = String(c.label || c.id); });
	const usedCats = [];
	const usedSet = {};
	const lines = ['#EXTM3U'];
	for (const s of current) {
		const uri = String(s.uri).trim();
		const ext = byUri[uri] || {};
		const cid = self.categoryOf(uri, lib) || '';
		let catLabel = '';
		if (cid === QUARANTINE_CAT_ID) catLabel = QUARANTINE_CAT;
		else if (cid) catLabel = idToLabel[cid] || cid;
		if (!catLabel) catLabel = ext.category || '';
		if (catLabel && !usedSet[catLabel]) { usedSet[catLabel] = true; usedCats.push(catLabel); }
		const attrs = [];
		if (catLabel) attrs.push('group-title="' + String(catLabel).replace(/"/g, '') + '"');
		if (ext.logo && /^https?:\/\//i.test(String(ext.logo))) {
			attrs.push('tvg-logo="' + String(ext.logo).replace(/"/g, '') + '"');
		}
		const lf = (lib.logos && lib.logos[self.encodeId(ext.uri || uri)]); // v2.0.48: резолв к первичному
		if (lf) attrs.push('rfm-logo="' + String(lf).replace(/[^a-zA-Z0-9._-]/g, '') + '"');
		const nm = String(s.name || s.title || uri).replace(/[\r\n]+/g, ' ').trim();
		lines.push('#EXTINF:-1 ' + attrs.join(' ') + ',' + nm);
		lines.push(ext.uri || uri);
		if (Array.isArray(ext.alternates)) {
			ext.alternates.forEach(function (a, i) {
				lines.push('#EXTINF:-1 ' + attrs.join(' ') + ',' + nm + ' — резерв ' + (i + 1));
				lines.push(String(a).trim());
			});
		}
	}
	const meta = { format: 'radio-for-me-m3u', version: 1, generated: new Date().toISOString(), categories: usedCats };
	return lines[0] + '\n' + '#RFM-DATA:' + JSON.stringify(meta) + '\n' + lines.slice(1).join('\n') + '\n';
}

function parseInput(text) {
	text = text.trim();
	if (!text) return null;

	// JSON: старый формат (массив записей) или полный (объект со stations и categories)
	if (text[0] === '[' || text[0] === '{') {
		let data = null;
		try {
			data = JSON.parse(text);
		} catch (e) {
			data = null;
		}
		if (data) {
			let stations = null;
			const catMap = {};
			if (Array.isArray(data)) {
				stations = data;
			} else if (Array.isArray(data.stations)) {
				stations = data.stations;
				const cats = Array.isArray(data.categories) ? data.categories : [];
				for (const c of cats) {
					if (!c) continue;
					if (typeof c === 'string') { catMap[c] = c; continue; }
					const key = String(c.id || c.label || '');
					if (key) catMap[key] = String(c.label || c.id);
				}
			}
			if (stations) {
				const out = [];
				for (const e of stations) {
					if (!e || typeof e.uri !== 'string' || !/^https?:\/\//i.test(e.uri)) continue;
					const name = String(e.name || e.title || e.uri);
					const rec = { service: e.service || 'webradio', name: name, title: String(e.title || name), uri: e.uri };
					if (e.logo) rec.logo = String(e.logo);
					const catKey = String(e.category || '');
					const catLabel = catMap[catKey] || (typeof e.category === 'string' ? e.category : '') || String(e.categoryLabel || '');
					if (catLabel) rec.category = catLabel;
					if (e.catlogo) rec.catlogo = String(e.catlogo);
					if (e.quarantine) rec.quarantine = true;
					if (typeof e.origCategory === 'string') rec.origCategory = e.origCategory;
					if (typeof e.origLabCat === 'string') rec.origLabCat = e.origLabCat;
					if (typeof e.quarantinedAt === 'string') rec.quarantinedAt = e.quarantinedAt;
					if (typeof e.attempts === 'number') rec.attempts = e.attempts;
					if (Array.isArray(e.alternates)) {
						const alts = [];
						for (const a of e.alternates) {
							if (typeof a === 'string' && /^https?:\/\//i.test(a)) alts.push(a);
						}
						if (alts.length) rec.alternates = alts;
					}
					out.push(rec);
				}
				return out.length ? out : null;
			}
			// разобрались, но списка станций внутри нет
			return null;
		}
	}

	// M3U / M3U8: записи #EXTINF + адрес потока под ними.
	// Поле ввода в Volumio однострочное: при вставке файла переводы строк
	// теряются и весь плейлист склеивается в одну строку. Восстанавливаем
	// границы записей — маркер #EXTINF всегда начинает новую строку
	if (text.indexOf('\n') === -1) {
		text = text.replace(/#EXTINF/gi, '\n#EXTINF');
	}
	if (/#EXTINF/i.test(text)) {
		const stations = [];
		let pending = null;
		const lines = text.split(/\r?\n/);
		for (const raw of lines) {
			const line = raw.trim();
			if (!line) continue;
			if (/^#EXTINF/i.test(line)) {
				pending = parseExtinf(line);
				// URL ищем только вне кавычек атрибутов, иначе логотип примем за поток
				const lineNoAttrs = line.replace(/([A-Za-z0-9_-]+)="([^"]*)"/g, ' ');
				const inlineUrl = lineNoAttrs.match(/(https?:\/\/[^#\s]+)/i);
				if (inlineUrl) {
					// Адрес прилип к названию при склейке — отрезаем его от имени
					const uri = inlineUrl[1];
					const rawName = (pending && pending.name) || '';
					const name = rawName.replace(/https?:\/\/\S+.*$/i, '').replace(/[,.\s]+$/, '').trim();
					const attrs = pending ? pending.attrs : {};
					const rec = { service: 'webradio', name: name || uri, title: name || uri, uri: uri };
					if (attrs['tvg-logo']) rec.logo = attrs['tvg-logo'];
					if (attrs['group-title']) rec.category = attrs['group-title'];
					const catlogo = attrs['tvg-catlogo'] || attrs['catlogo'];
					if (catlogo) rec.catlogo = catlogo;
					// v1.6: наши атрибуты — категория и локальный логотип
					if (attrs['rfm-cat']) rec.category = attrs['rfm-cat'];
					if (attrs['rfm-logo']) rec.rfmlogo = attrs['rfm-logo'];
					stations.push(rec);
					pending = null;
				}
			} else if (line[0] === '#') {
				continue; // прочие директивы (#EXTM3U, комментарии и т. п.)
			} else {
				const mu = line.match(/^(https?:\/\/[^#\s]+)/i);
				if (!mu) { pending = null; continue; }
				// Адрес без записи #EXTINF перед ним — шапка или мусор, пропускаем:
				// ссылка из комментария не должна стать станцией с URL вместо имени
				if (!pending) continue;
				const uri = mu[1];
				const attrs = pending.attrs;
				const name = pending.name || uri;
				const rec = { service: 'webradio', name: name, title: name, uri: uri };
				if (attrs['tvg-logo']) rec.logo = attrs['tvg-logo'];
				if (attrs['group-title']) rec.category = attrs['group-title'];
				const catlogo = attrs['tvg-catlogo'] || attrs['catlogo'];
				if (catlogo) rec.catlogo = catlogo;
				// v1.6: наши атрибуты — категория и локальный логотип
				if (attrs['rfm-cat']) rec.category = attrs['rfm-cat'];
				if (attrs['rfm-logo']) rec.rfmlogo = attrs['rfm-logo'];
				stations.push(rec);
				pending = null;
			}
		}
		if (stations.length) return groupAlternates(stations);
	}

	// Одиночный URL
	if (/^https?:\/\//i.test(text) && !/\s/.test(text)) {
		return [{ service: 'webradio', name: text, title: text, uri: text }];
	}

	// Свободный текст: вытаскиваем URL и имена перед ними
	const stations2 = [];

	const chunks = text.split(/(?=https?:\/\/)/i);
	for (const chunk of chunks) {
		const mu = chunk.match(/(https?:\/\/[^#\s]+)/i);
		if (!mu) continue;
		const uri = mu[1];
		const pre = chunk.slice(0, chunk.indexOf(uri)).trim();
		let name = '';
		const extinf = pre.match(/#EXTINF[^,]*,(.*)$/);
		if (extinf) {
			name = extinf[1].trim();
		} else if (pre) {
			name = pre.replace(/,\s*$/, '').trim();
		}
		stations2.push({ service: 'webradio', name: name || uri, title: name || uri, uri: uri });
	}
	return stations2.length ? stations2 : null;
}

// Разбор строки #EXTINF: атрибуты — до первой запятой, название — после неё
function parseExtinf(line) {
	const ci = line.indexOf(',');
	const head = ci === -1 ? line : line.slice(0, ci);
	const name = ci === -1 ? '' : line.slice(ci + 1).trim();
	const attrs = {};
	const attrRe = /([A-Za-z0-9_-]+)="([^"]*)"/g;
	let m;
	while ((m = attrRe.exec(head)) !== null) attrs[m[1].toLowerCase()] = m[2];
	return { attrs: attrs, name: name };
}

// Чистые функции для автотестов CI. На работу плагина не влияет.
RadioForMe._test = {
	follow: follow,
	readZipEntries: readZipEntries,
	readZipManifestFile: readZipManifestFile,
	makeZip: makeZip,
	crc32: crc32,
	atomicWriteFileSync: atomicWriteFileSync,
	MAX_ZIP_FILE_BYTES: MAX_ZIP_FILE_BYTES,
	MAX_ZIP_ENTRIES: MAX_ZIP_ENTRIES,
	MAX_ZIP_ENTRY_UNCOMPRESSED: MAX_ZIP_ENTRY_UNCOMPRESSED,
	MAX_ZIP_TOTAL_UNCOMPRESSED: MAX_ZIP_TOTAL_UNCOMPRESSED
};
