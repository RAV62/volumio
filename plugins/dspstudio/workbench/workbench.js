'use strict';

/* Raspberry DSP Studio · Workbench
 * A single-page, dependency-free controller.  It edits one JSON revision in
 * memory and talks only to the local Workbench API.  There is no audio code here.
 */
(function () {
  const $ = (id) => document.getElementById(id);
  const clone = (value) => JSON.parse(JSON.stringify(value));
  const SOURCES = ['L', 'R', 'sum'];
  const RANGE_KINDS = ['full', 'lowpass', 'highpass', 'bandpass'];
  const RANGE_FILTER_KINDS = ['lowpass', 'highpass', 'bandpass'];
  const FILTER_TYPES = ['linkwitz_riley', 'butterworth'];
  const EQ_TYPES = ['peaking', 'lowshelf', 'highshelf'];
  const MAX_EQ_BANDS = 10;
  const DEFAULT_COMPRESSOR = { threshold_db: -18, ratio: 4, attack_ms: 10, release_ms: 200, makeup_gain_db: 0 };
  // No optimistic eight-channel default: until the server reports the selected
  // playback card, no output is offered for editing.
  let CHANNEL_COUNT = 0;
  const COPY_FIELDS = [
    { key: 'range', labelKey: 'sectionRange' },
    { key: 'eq', labelKey: 'sectionEq' },
    { key: 'compressor', labelKey: 'sectionComp' },
    { key: 'gain_db', labelKey: 'sectionGain' },
    { key: 'delay_ms', labelKey: 'sectionDelay' },
    { key: 'inverted', labelKey: 'sectionPolarity' },
  ];
  const A = {
    lang: 'ru', csrf: '', state: null, view: null, draft: null, saved: '',
    selected: 1, busy: false, applying: false, plan: null, previewError: '',
    inputErrors: {}, langBefore: null,
    runtime: null, runtimeTimer: null, runtimeBusy: null, runtimeInFlight: false, runtimeFailed: false,
    playback: null, playbackBusy: false, playbackInFlight: false, playbackUpdatedAt: 0,
    restartingAudio: false,
    eqDragging: null, copySource: null, copyTargets: [], copyFields: [], settingsSection: null, sectionSnapshot: null,
  };

  function syncChannelCount(state) {
    const selected = state && state.catalog && state.catalog.ok && state.catalog.data
      ? state.catalog.data.selected : null;
    const count = Number(selected && selected.channels);
    CHANNEL_COUNT = Number.isInteger(count) && count > 0 ? count : 0;
  }

  function schemeRequiredChannels(scheme) {
    const reported = Number(scheme && scheme.required_channels);
    if (Number.isInteger(reported) && reported >= 1) return reported;
    const enabled = scheme && Array.isArray(scheme.enabled_outputs) ? scheme.enabled_outputs : [];
    const outputs = scheme && Array.isArray(scheme.outputs)
      ? scheme.outputs.filter((item) => item && item.enabled).map((item) => Number(item.output) || 1) : [];
    const numbers = enabled.length ? enabled.map((item) => Number(item) || 1) : outputs;
    return Math.max(1, ...numbers);
  }

  const STR = {
    ru: {
      pageTitle: 'DSP Studio · Рабочее место', brandEyebrow: 'RASPBERRY DSP STUDIO', brandTitle: 'Рабочее место', nowPlaying: 'Сейчас играет',
      footerAudioAria: 'Воспроизведение и звук', playbackPlay: 'Воспроизвести', playbackPause: 'Пауза', playbackPlaying: 'Играет', playbackPaused: 'Пауза', playbackStopped: 'Остановлено', playbackUnavailable: 'Плеер недоступен', playbackLoading: 'Плеер…', playbackNoTrack: 'Нет выбранного трека', restartAudio: 'Перезапуск звука', restartingAudio: 'Перезапуск звука…', audioRestartDone: 'CamillaDSP перезапущен. Звук снова готов.', audioRestartReconnect: 'CamillaDSP перезапущен. Связь со звуком ещё восстанавливается.', audioRestartPlaybackPaused: 'CamillaDSP перезапущен, но воспроизведение осталось на паузе. Нажмите «Воспроизвести», когда связь восстановится.', audioRestartFailed: 'Не удалось перезапустить CamillaDSP: {message}', outputBadge: 'Выход', bitUnit: 'бит', channelUnit: 'кан.', outputUnavailable: 'Выход недоступен', outputUnknown: 'Выход без данных о формате', outputTitle: 'Формат, который CamillaDSP передаёт на активный выход по текущей конфигурации',
      schemes: 'Схемы', history: 'История', save: 'Сохранить', review: 'Проверить и применить',
      pairTitle: 'Вход в рабочее место', pairLead: 'Введите пароль из настроек плагина в Volumio. Это тихая локальная авторизация: она не меняет звук.',
      pairCodeLabel: 'Пароль входа', pairSubmit: 'Войти', pairWhereTitle: 'Где задать пароль?', pairWhereBody: 'Откройте Volumio → Настройки → Плагины → Raspberry DSP Studio → «Рабочее место в локальной сети». Там же его можно заменить; по умолчанию установлен 0000.', pairLocalNote: 'Только ваша локальная сеть · без облака',
      invalidCodeLength: 'Введите пароль из 4 цифр.', sessionExpired: 'Подключение завершено. Введите пароль из настроек Volumio.', sessionExpiredTitle: 'Сессия рабочего места истекла',
      welcomeEyebrow: 'ТИХАЯ НАСТРОЙКА', welcomeTitle: 'Соберите звук по выходам.', welcomeBody: 'Выберите сохранённую схему или создайте новую из проверенной основы. Черновик живёт только в этой вкладке, пока вы не сохраните его.',
      newScheme: 'Новая схема', chooseSaved: 'Выбрать сохранённую', outputsShort: 'выходов', editedScheme: 'РЕДАКТИРУЕМАЯ СХЕМА',
      nameAndNote: 'Название и заметка', schemeNote: 'Заметка к схеме', noteHint: 'Например: что измерено, для какого салона или комнаты эта версия.', schemeNameAria: 'Название схемы',
      signalEyebrow: 'СХЕМА СИГНАЛА', signalTitle: 'Два входа — {count} выходов',
      signalLegendAria: 'Обозначения проводов', signalLegendL: 'от L', signalLegendR: 'от R', signalLegendSum: 'сумма L + R', signalLegendOff: 'выключен',
      signalCountOn: 'включено', signalCountOff: 'выключено', signalCountsAria: 'Включено {on} из {count} выходов, выключено {off}',
      signalSourceCaption: 'Volumio · стерео', signalInputEyebrow: 'ВХОД', signalInputLeft: 'левый канал', signalInputRight: 'правый канал',
      signalOffHint: 'В тракте не участвует', signalFootHint: 'Нажмите на кубик, чтобы выбрать выход',
      responseEyebrow: 'РАСЧЁТНАЯ АЧХ', responseTitle: 'Форма диапазонов',
      graphCaption: 'Оценка АЧХ по типам и порядкам кроссоверов, PEQ, усилению и компенсации компрессора из черновика. Это не измерение микрофоном; сжатие уровня зависит от сигнала.',
      libraryEyebrow: 'БИБЛИОТЕКА', schemesTitle: 'Мои схемы', savedSchemes: 'Сохранённые схемы', createFromBase: 'Создать из основы', createHint: 'Новая схема получит ревизию 1 и не изменит звук, пока вы не проверите и не примените её.',
      journalEyebrow: 'ЖУРНАЛ', historyTitle: 'История применений', historyHint: 'Каждая попытка включает проверку на живом звуке. Если новая настройка не подтвердилась, прежняя конфигурация возвращается автоматически.',
      reviewEyebrow: 'ПРОВЕРКА ПЕРЕД ПЕРЕКЛЮЧЕНИЕМ', reviewTitle: 'Что будет применено', confirmApply: 'Я понимаю: перед переключением звук плавно приглушается и затем плавно возвращается; возможен короткий перерыв звука. Если проверка не удастся, прежняя настройка вернётся автоматически.', cancel: 'Отмена', applyNow: 'Применить и проверить',
      discard: 'Понятно', discardAction: 'Не сохранять изменения', discardTitle: 'Есть несохранённые изменения', discardBody: 'Если открыть или создать другую схему, правки этого черновика будут потеряны.', discardCancel: 'Вернуться к редактированию',
      schemeNameError: 'Введите название схемы (не более 80 символов).', unnamed: 'Без имени', outputDefault: 'Выход {n}', outputTitle: 'Выход {n}', revShort: 'рев.', revPill: 'рев. {n}', basedOn: 'Основа: {name}', basedOnScheme: 'Основа: другая личная схема', basedOnBuiltin: 'Основа: {name}',
      rangeFull: 'Полный диапазон', rangeLowpass: 'Только низкие частоты', rangeHighpass: 'Только высокие частоты', rangeBandpass: 'Полоса частот',
      rangeLowLabel: 'Нижняя граница', rangeHighLabel: 'Верхняя граница', rangeFrom: 'от {value}', rangeTo: 'до {value}', rangeBetween: '{low} – {high}', fullRange: '20 Гц – 20 кГц', unitHz: 'Гц', unitKhz: 'кГц', off: 'ВЫКЛ', onShort: 'ВКЛ',
      rangeLabel: 'Диапазон частот', nameLabel: 'Имя выхода', sourceLabel: 'Источник сигнала', enabledLabel: 'Выход включён', enabledOn: 'Включён', enabledOff: 'Выключен', sourceSum: 'L + R (сумма)', sourceSumShort: 'L + R',
      gainLabel: 'Усиление', delayLabel: 'Задержка', polarityLabel: 'Полярность', polarityNormal: 'Обычная', polarityInverted: 'Инвертирована', invertedShort: 'инв.',
      gainWarning: 'Положительное усиление может перегрузить выход. Начните с отрицательного значения и увеличивайте осторожно.', delayDistance: '≈ {cm} см по воздуху', delayHelp: 'Задержка применяется к этому выходу после усиления.', inspectorFootnote: 'Имя, диапазон, усиление, задержка и полярность хранятся в ревизии схемы. Изменения попадают в звук только после сохранения и отдельного подтверждённого применения.',
      bypassLabel: 'Байпас', bypassOn: 'В обход', bypassOff: 'Обработка активна', bypassShort: 'БАЙПАС', bypassHint: 'Обходит диапазон, EQ, компрессор, усиление, задержку и полярность. Маршрут входа и защитный лимитер сохраняются.', bypassGraph: 'Для выбранного выхода включён байпас: его обработка обойдена, кривая — 0 дБ.', sectionStateBypassed: 'обход',
      turnOn: 'Включить выход {n}', turnOff: 'Выключить выход {n}', tuneOutput: 'Настроить выход {n}: {name}', openOutput: 'Открыть выход {n}',
      saved: 'Сохранено', unsavedChanges: 'Есть несохранённые изменения', hasErrors: 'Проверьте поля', savedSub: 'Ревизия {rev} · {time}', unsavedSub: 'Черновик · ревизия {rev} на устройстве', errorsSub: 'Сохранение недоступно, пока есть ошибки', saveFirstReview: 'Сначала сохраните ревизию', savedToast: 'Ревизия {rev} сохранена. Звук пока не изменён.', createdToast: 'Создана новая схема «{name}». Проверьте её перед применением.', openedToast: 'Схема «{name}» открыта для редактирования.',
      schemesEmpty: 'Сохранённых личных схем пока нет. Создайте первую из основы ниже.', schemesHiddenForCard: 'Скрыто схем для других карт: {count}. Их настройки сохранены; здесь можно работать только с {available} выходами.', schemesUnavailable: 'Не удалось получить список схем: {message}', historyEmpty: 'Применений пока не было. Первое появится здесь после проверки схемы.', historyUnavailable: 'Не удалось прочитать историю: {message}', applied: 'Применено и проверено', notApplied: 'Не применено', resultLabel: 'Результат', previousLabel: 'Прежде играла', previousUnknown: 'прежняя конфигурация (снимок сохранён)', previousPersonal: '{name}, ревизия {revision}', historyUnknownScheme: 'Схема',
      activeBadge: 'Играет', openBadge: 'Открыта', createBase: 'Создать', baseUnavailable: 'Основы недоступны: {message}',
      'base.stereo_2_0.name': 'Стерео 2.0 — прозрачная основа', 'base.stereo_2_0.desc': 'Два полнодиапазонных выхода L и R. Спокойная отправная точка.',
      'base.four_way_4_0.name': 'Четырёхполосная 4.0 — учебный пример', 'base.four_way_4_0.desc': 'Восемь выходов: ВЧ >2 кГц, СЧ 500–2000 Гц, НЧ 120–500 Гц и бас 20–120 Гц. Учебная основа, не готовая коррекция комнаты.',
      'base.stereo_2_1.name': 'Стерео 2.1 — 3 выхода', 'base.stereo_2_1.desc': 'L и R с ФВЧ 80 Гц и моно-сабвуфер с полосой 20–80 Гц. Стартовые срезы Линквица — Райли 4-го порядка; проверьте по акустике.',
      'base.stereo_2way_4.name': 'Стерео 2 полосы — 4 выхода', 'base.stereo_2way_4.desc': 'Для каждого канала: ВЧ выше 2 кГц и НЧ ниже 2 кГц. Стартовые срезы Линквица — Райли 4-го порядка.',
      'base.stereo_3way_6.name': 'Стерео 3 полосы — 6 выходов', 'base.stereo_3way_6.desc': 'ВЧ выше 3 кГц, СЧ 300–3000 Гц, НЧ ниже 300 Гц на канал. Стартовые срезы Линквица — Райли 4-го порядка.',
      'base.car_personal_6_0.name': 'Личная 6.0 — готовая настройка', 'base.car_personal_6_0.desc': 'Проверенная основа для вашего восьмиканального тракта. Её можно менять и сохранить как новую схему.',
      'base.car_standard_8ch.name': 'Штатная 8-канальная основа', 'base.car_standard_8ch.desc': 'Восемь включённых выходов с готовым распределением для учебного примера.',
      preparingPreview: 'Готовлю свежую проверку…', opening: 'Открываю схему…', creating: 'Создаю схему…', applying: 'Применяю и проверяю звук…', checking: 'Проверяю…',
      appliedToast: 'Схема применена и проверена на живом звуке. Снимок прежней настройки записан в историю.', appliedToastTitle: 'Готово',
      reviewScheme: 'Схема и ревизия', reviewDevice: 'Карточка вывода', reviewFormat: 'Формат', reviewBasis: 'Основание расчёта', reviewOutputs: 'Выходы в этой ревизии',
      'basis.current-active-config': 'Текущий активный конфиг', 'basis.profile-default': 'Профиль устройства по умолчанию', reviewDeviceValue: '{card} · устройство {device}', basisUnknown: 'Профиль устройства',
      reviewInterrupt: 'При подтверждении звук может коротко прерваться: CamillaDSP остановится, проверит новую конфигурацию и включит её. Если проверка не пройдёт, вернётся прежняя конфигурация.', reviewNoOutputs: 'В этой схеме нет включённых выходов.',
      applyFailed: 'Применить не удалось. Звук не подтверждён как активный.', rolledBack: 'Прежняя конфигурация восстановлена автоматически.', previewAgain: 'Нажмите «Отмена», затем снова «Проверить и применить», чтобы построить новую проверку.', close: 'Закрыть',
      savedConflict: 'Схема уже изменена в другом окне. Сохраните ещё раз после обновления или откройте заново.', planStale: 'Схема или активная настройка изменились. Постройте проверку заново.', notDirty: 'Изменений нет — ревизия уже сохранена.', fixErrorsFirst: 'Исправьте ошибки в полях перед сохранением.', networkError: 'Нет ответа от локального сервера. Проверьте соединение и повторите.', unknownError: 'Неизвестная ошибка.', bootError: 'Не удалось связаться с рабочим местом. Убедитесь, что плагин запущен, и обновите страницу.', busyPleaseWait: 'Дождитесь завершения операции.', currentConfigUnknown: 'Активная настройка', currentConfigBuiltin: 'Встроенная схема',
      'err.INVALID_PAIR_CODE': 'Неверный пароль. Посмотрите актуальный пароль в настройках Volumio.', 'err.PAIR_RATE_LIMITED': 'Слишком много попыток. Подождите 5 минут и попробуйте снова.', 'err.AUTH_REQUIRED': 'Нужно заново войти в рабочее место.', 'err.CSRF_REFUSED': 'Страница устарела. Обновите её и повторите действие.', 'err.ORIGIN_REFUSED': 'Запрос с другого адреса отклонён.', 'err.JSON_REQUIRED': 'Сервер не принял формат запроса.', 'err.PAYLOAD_TOO_LARGE': 'Схема слишком большая для сохранения.', 'err.INVALID_JSON': 'Повреждённый запрос.', 'err.INVALID_REQUEST': 'Запрос не прошёл проверку.', 'err.WORKBENCH_BUSY': 'Другая операция ещё выполняется. Подождите секунду и повторите.', 'err.CONFIRMATION_REQUIRED': 'Нужно явно подтвердить переключение.', 'err.NO_PENDING_PREVIEW': 'Проверка устарела или уже использована. Постройте новую.', 'err.SCHEME_REVISION_CONFLICT': 'Схема уже изменена в другом окне. Откройте её заново, чтобы не потерять чужие правки.', 'err.PLAN_STALE': 'Активный конфиг, профиль или ревизия изменились после проверки. Постройте новую.', 'err.CARD_NOT_FOUND': 'Подключённая звуковая карта не найдена. Проверьте устройство и профиль Volumio.', 'err.BACKEND_IO_ERROR': 'Аудиобэкенд не ответил. Повторите попытку; настройки не изменены.', 'err.NEEDS_ROOT': 'Для переключения нужны права служебной службы плагина. Звук не изменён.', 'err.NO_PERSONAL_SCHEME': 'Схема не выбрана или не найдена.', 'err.UNKNOWN': 'Операция не подтверждена. Проверьте текущую схему и историю применений.', 'err.PLAYBACK_UNAVAILABLE': 'Плеер Volumio недоступен. Проверьте, что он запущен.', 'err.PLAYBACK_TIMEOUT': 'Плеер Volumio не ответил вовремя. Повторите попытку.', 'err.AUDIO_RESTARTING': 'Звук уже перезапускается.', 'err.AUDIO_RESTART_TIMEOUT': 'Служба звука не подтвердила перезапуск вовремя. Проверьте состояние CamillaDSP.', 'err.AUDIO_RESTART_FAILED': 'Не удалось перезапустить CamillaDSP. Проверьте службу звука.',
      'v.nameRequired': 'Введите имя выхода, чтобы его было легко узнать.', 'v.sourceRequired': 'Выберите L, R или L + R.', 'v.numberInvalid': 'Введите число.', 'v.rangeBounds': 'Частота должна быть от 20 до 20000 Гц.', 'v.rangeOrder': 'Нижняя граница должна быть ниже верхней.', 'v.rangeKind': 'Выберите диапазон из списка.', 'v.gainRange': 'Усиление должно быть от −24 до +6 дБ.', 'v.delayRange': 'Задержка должна быть от 0 до 20 мс.', 'v.nameLong': 'Имя выхода слишком длинное.', 'v.outputsNotAvailable': 'Схема использует выходы, которых нет у выбранной звуковой карты (доступно {count}). Отключите недоступные выходы или выберите подходящую основу.', schemeNeedsOutputs: 'Нужно выходов: {needed}; у карты доступно {available}'
    },
    en: {
      pageTitle: 'DSP Studio · Workbench', brandEyebrow: 'RASPBERRY DSP STUDIO', brandTitle: 'Workbench', nowPlaying: 'Now playing',
      footerAudioAria: 'Playback and sound', playbackPlay: 'Play', playbackPause: 'Pause', playbackPlaying: 'Playing', playbackPaused: 'Paused', playbackStopped: 'Stopped', playbackUnavailable: 'Player unavailable', playbackLoading: 'Player…', playbackNoTrack: 'No track selected', restartAudio: 'Restart sound', restartingAudio: 'Restarting sound…', audioRestartDone: 'CamillaDSP restarted. Sound is ready again.', audioRestartReconnect: 'CamillaDSP restarted. Sound is still reconnecting.', audioRestartPlaybackPaused: 'CamillaDSP restarted, but playback stayed paused. Press Play when the connection is back.', audioRestartFailed: 'Could not restart CamillaDSP: {message}', outputBadge: 'Output', bitUnit: 'bit', channelUnit: 'ch', outputUnavailable: 'Output unavailable', outputUnknown: 'Output format unknown', outputTitle: 'Format CamillaDSP is sending to the active output with the current configuration',
      schemes: 'Schemes', history: 'History', save: 'Save', review: 'Review & apply',
      pairTitle: 'Sign in to the workbench', pairLead: 'Enter the password from the Volumio plugin settings. This is a silent local sign-in: it never changes the sound.',
      pairCodeLabel: 'Sign-in password', pairSubmit: 'Sign in', pairWhereTitle: 'Where is the password?', pairWhereBody: 'Open Volumio → Settings → Plugins → Raspberry DSP Studio → “Workbench on this network”. You can replace it there; the default is 0000.', pairLocalNote: 'Your local network only · no cloud',
      invalidCodeLength: 'Enter the 4-digit password.', sessionExpired: 'Your page session ended. Enter the password from the Volumio settings.', sessionExpiredTitle: 'Workbench session expired',
      welcomeEyebrow: 'QUIET TUNING', welcomeTitle: 'Shape sound, output by output.', welcomeBody: 'Open a saved scheme or create one from a trusted starting point. A draft lives only in this tab until you save it.',
      newScheme: 'New scheme', chooseSaved: 'Choose a saved scheme', outputsShort: 'outputs', editedScheme: 'SCHEME BEING EDITED',
      nameAndNote: 'Name and note', schemeNote: 'Scheme note', noteHint: 'For example: what was measured, and for which car cabin or room this revision is.', schemeNameAria: 'Scheme name',
      signalEyebrow: 'SIGNAL MAP', signalTitle: 'Two inputs — {count} outputs',
      signalLegendAria: 'Wire legend', signalLegendL: 'from L', signalLegendR: 'from R', signalLegendSum: 'sum L + R', signalLegendOff: 'disabled',
      signalCountOn: 'enabled', signalCountOff: 'disabled', signalCountsAria: 'Enabled {on} of {count} outputs, disabled {off}',
      signalSourceCaption: 'Volumio · stereo', signalInputEyebrow: 'INPUT', signalInputLeft: 'left channel', signalInputRight: 'right channel',
      signalOffHint: 'Not in the signal path', signalFootHint: 'Click a cube to select an output',
      responseEyebrow: 'CALCULATED RESPONSE', responseTitle: 'Shape of the ranges',
      graphCaption: 'Estimated response from the draft’s crossover types and orders, PEQ, gains and compressor make-up. It is not a microphone measurement; level compression depends on the signal.',
      libraryEyebrow: 'LIBRARY', schemesTitle: 'My schemes', savedSchemes: 'Saved schemes', createFromBase: 'Create from a starting point', createHint: 'A new scheme starts at revision 1 and does not change the sound until you review and apply it.',
      journalEyebrow: 'JOURNAL', historyTitle: 'Apply history', historyHint: 'Every attempt includes a live-sound verification. If the new tuning cannot be verified, the previous configuration is restored automatically.',
      reviewEyebrow: 'REVIEW BEFORE SWITCHING', reviewTitle: 'What will be applied', confirmApply: 'I understand that the sound is faded down before switching and faded back afterwards; there may be a short interruption. If the check fails, the previous tuning will be restored automatically.', cancel: 'Cancel', applyNow: 'Apply & verify',
      discard: 'Got it', discardAction: 'Discard changes', discardTitle: 'Unsaved changes', discardBody: 'Opening or creating another scheme will discard the edits in this draft.', discardCancel: 'Keep editing',
      schemeNameError: 'Enter a scheme name (up to 80 characters).', unnamed: 'Unnamed', outputDefault: 'Output {n}', outputTitle: 'Output {n}', revShort: 'rev.', revPill: 'rev. {n}', basedOn: 'Based on: {name}', basedOnScheme: 'Based on: another personal scheme', basedOnBuiltin: 'Based on: {name}',
      rangeFull: 'Full range', rangeLowpass: 'Low frequencies only', rangeHighpass: 'High frequencies only', rangeBandpass: 'Frequency band',
      rangeLowLabel: 'Lower cutoff', rangeHighLabel: 'Upper cutoff', rangeFrom: 'from {value}', rangeTo: 'up to {value}', rangeBetween: '{low} – {high}', fullRange: '20 Hz – 20 kHz', unitHz: 'Hz', unitKhz: 'kHz', off: 'OFF', onShort: 'ON',
      rangeLabel: 'Frequency range', nameLabel: 'Output name', sourceLabel: 'Input source', enabledLabel: 'Output enabled', enabledOn: 'Enabled', enabledOff: 'Disabled', sourceSum: 'L + R (sum)', sourceSumShort: 'L + R',
      gainLabel: 'Gain', delayLabel: 'Delay', polarityLabel: 'Polarity', polarityNormal: 'Normal', polarityInverted: 'Inverted', invertedShort: 'inv.',
      gainWarning: 'Positive gain can overload an output. Start with a negative value and increase it carefully.', delayDistance: '≈ {cm} cm through air', delayHelp: 'Delay is applied to this output after gain.', inspectorFootnote: 'Name, range, gain, delay and polarity belong to the scheme revision. Edits reach the sound only after saving and a separate confirmed apply.',
      bypassLabel: 'Bypass', bypassOn: 'Bypassed', bypassOff: 'Processing active', bypassShort: 'BYPASS', bypassHint: 'Skips range, EQ, compressor, gain, delay and polarity. Input routing and the safety limiter stay in place.', bypassGraph: 'Bypass is on for the selected output: its processing is skipped, so the curve is 0 dB.', sectionStateBypassed: 'bypass',
      turnOn: 'Enable output {n}', turnOff: 'Disable output {n}', tuneOutput: 'Edit output {n}: {name}', openOutput: 'Open output {n}',
      saved: 'Saved', unsavedChanges: 'Unsaved changes', hasErrors: 'Check the fields', savedSub: 'Revision {rev} · {time}', unsavedSub: 'Draft · revision {rev} on the device', errorsSub: 'Saving is unavailable until the errors are fixed', saveFirstReview: 'Save the revision first', savedToast: 'Revision {rev} saved. Sound is not changed yet.', createdToast: 'New scheme “{name}” created. Review it before applying.', openedToast: 'Scheme “{name}” is open for editing.',
      schemesEmpty: 'No personal schemes yet. Create the first one from a starting point below.', schemesHiddenForCard: 'Schemes for other cards are hidden: {count}. Their settings are preserved; this card works with {available} outputs only.', schemesUnavailable: 'Could not load schemes: {message}', historyEmpty: 'No apply attempts yet. The first one will appear here after you review and apply a scheme.', historyUnavailable: 'Could not read history: {message}', applied: 'Applied and verified', notApplied: 'Not applied', resultLabel: 'Result', previousLabel: 'Previously playing', previousUnknown: 'previous configuration (snapshot recorded)', previousPersonal: '{name}, revision {revision}', historyUnknownScheme: 'Scheme',
      activeBadge: 'Playing', openBadge: 'Open', createBase: 'Create', baseUnavailable: 'Starting points unavailable: {message}',
      'base.stereo_2_0.name': 'Stereo 2.0 — transparent starting point', 'base.stereo_2_0.desc': 'Two full-range outputs, L and R. A calm baseline.',
      'base.four_way_4_0.name': 'Four-way 4.0 — example', 'base.four_way_4_0.desc': 'Eight outputs: highs >2 kHz, mids 500–2000 Hz, low-mids 120–500 Hz and bass 20–120 Hz. A teaching starting point, not room correction.',
      'base.stereo_2_1.name': 'Stereo 2.1 — 3 outputs', 'base.stereo_2_1.desc': 'L and R high-passed at 80 Hz plus a mono subwoofer band 20–80 Hz. Starter Linkwitz–Riley 4th-order crossovers; verify against your speakers.',
      'base.stereo_2way_4.name': '2-way stereo — 4 outputs', 'base.stereo_2way_4.desc': 'Each channel: highs above 2 kHz and lows below 2 kHz. Starter Linkwitz–Riley 4th-order crossovers.',
      'base.stereo_3way_6.name': '3-way stereo — 6 outputs', 'base.stereo_3way_6.desc': 'Highs above 3 kHz, mids 300–3000 Hz and lows below 300 Hz per channel. Starter Linkwitz–Riley 4th-order crossovers.',
      'base.car_personal_6_0.name': 'Personal 6.0 — ready tuning', 'base.car_personal_6_0.desc': 'The verified starting point for your eight-output setup. Change it and save as a new scheme.',
      'base.car_standard_8ch.name': 'Standard 8-channel starting point', 'base.car_standard_8ch.desc': 'Eight enabled outputs with a ready routing example.',
      preparingPreview: 'Preparing a fresh check…', opening: 'Opening scheme…', creating: 'Creating scheme…', applying: 'Applying and verifying sound…', checking: 'Checking…',
      appliedToast: 'The scheme was applied and verified on live sound. A snapshot of the previous tuning is in the history.', appliedToastTitle: 'Done',
      reviewScheme: 'Scheme and revision', reviewDevice: 'Output card', reviewFormat: 'Format', reviewBasis: 'Preview basis', reviewOutputs: 'Outputs in this revision',
      'basis.current-active-config': 'Current active config', 'basis.profile-default': 'Device profile default', reviewDeviceValue: '{card} · device {device}', basisUnknown: 'Device profile',
      reviewInterrupt: 'When confirmed, sound may stop briefly: CamillaDSP stops, validates the new configuration and starts it. If verification fails, the previous configuration is restored.', reviewNoOutputs: 'No outputs are enabled in this scheme.',
      applyFailed: 'The apply did not succeed. Sound was not verified as live.', rolledBack: 'The previous configuration was restored automatically.', previewAgain: 'Close this review, then choose “Review & apply” again to prepare a fresh check.', close: 'Close',
      savedConflict: 'The scheme was changed in another window. Refresh or reopen it before saving again.', planStale: 'The scheme or active tuning changed. Build a new review.', notDirty: 'Nothing to save — this revision is already stored.', fixErrorsFirst: 'Fix the field errors before saving.', networkError: 'No response from the local server. Check the connection and try again.', unknownError: 'Unknown error.', bootError: 'Could not reach the workbench. Make sure the plugin is running, then refresh this page.', busyPleaseWait: 'Wait for the current operation to finish.', currentConfigUnknown: 'Active tuning', currentConfigBuiltin: 'Built-in scheme',
      'err.INVALID_PAIR_CODE': 'The password did not match. Check the current password in Volumio settings.', 'err.PAIR_RATE_LIMITED': 'Too many attempts. Wait 5 minutes and try again.', 'err.AUTH_REQUIRED': 'This page needs to sign in again.', 'err.CSRF_REFUSED': 'The page is out of date. Refresh it and repeat.', 'err.ORIGIN_REFUSED': 'A request from another address was refused.', 'err.JSON_REQUIRED': 'The server did not accept the request format.', 'err.PAYLOAD_TOO_LARGE': 'The scheme is too large to save.', 'err.INVALID_JSON': 'Malformed request.', 'err.INVALID_REQUEST': 'The request failed validation.', 'err.WORKBENCH_BUSY': 'Another operation is still running. Wait a second and retry.', 'err.CONFIRMATION_REQUIRED': 'Explicit confirmation is required for a live switch.', 'err.NO_PENDING_PREVIEW': 'This review is stale or already used. Prepare a new one.', 'err.SCHEME_REVISION_CONFLICT': 'The scheme changed in another window. Reopen it to avoid overwriting other edits.', 'err.PLAN_STALE': 'The active config, profile or revision changed after review. Prepare a new review.', 'err.CARD_NOT_FOUND': 'No connected sound card was found. Check the device and the Volumio profile.', 'err.BACKEND_IO_ERROR': 'The audio backend did not answer. Try again; settings were not changed.', 'err.NEEDS_ROOT': 'A switch needs the plugin service privileges. Sound was not changed.', 'err.NO_PERSONAL_SCHEME': 'The scheme is not selected or was not found.', 'err.UNKNOWN': 'The operation was not verified. Check the current scheme and apply history.', 'err.PLAYBACK_UNAVAILABLE': 'The Volumio player is unavailable. Check that it is running.', 'err.PLAYBACK_TIMEOUT': 'The Volumio player did not reply in time. Try again.', 'err.AUDIO_RESTARTING': 'Sound is already restarting.', 'err.AUDIO_RESTART_TIMEOUT': 'The audio service did not confirm the restart in time. Check the CamillaDSP service.', 'err.AUDIO_RESTART_FAILED': 'Could not restart CamillaDSP. Check the audio service.',
      'v.nameRequired': 'Enter an output name so it is easy to recognise.', 'v.sourceRequired': 'Choose L, R or L + R.', 'v.numberInvalid': 'Enter a number.', 'v.rangeBounds': 'Frequency must be between 20 and 20000 Hz.', 'v.rangeOrder': 'The lower cutoff must be below the upper cutoff.', 'v.rangeKind': 'Choose a range from the list.', 'v.gainRange': 'Gain must be between −24 and +6 dB.', 'v.delayRange': 'Delay must be between 0 and 20 ms.', 'v.nameLong': 'The output name is too long.', 'v.outputsNotAvailable': 'This scheme uses outputs that the selected sound card does not have ({count} available). Disable the unavailable outputs or choose a suitable starting point.', schemeNeedsOutputs: 'Needs {needed} outputs; the card has {available} available'
    }
  };

  function T(key, params) {
    const table = STR[A.lang] || STR.ru;
    let value = Object.prototype.hasOwnProperty.call(table, key) ? table[key] : (STR.en[key] || key);
    if (params) value = value.replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
    return value;
  }
  function hasString(key) { return Object.prototype.hasOwnProperty.call(STR[A.lang], key) || Object.prototype.hasOwnProperty.call(STR.en, key); }

  // ------------------------------ DOM helpers -------------------------------
  function h(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') node.className = value;
      else if (key === 'text') node.textContent = value;
      else if (key === 'value') node.value = value;
      else if (key === 'checked') node.checked = Boolean(value);
      else if (key === 'disabled') node.disabled = Boolean(value);
      else if (key === 'selected') node.selected = Boolean(value);
      else if (key === 'hidden') node.hidden = Boolean(value);
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
      else node.setAttribute(key, value === true ? '' : String(value));
    }
    appendChildren(node, children);
    return node;
  }
  function S(tag, attrs) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value === undefined || value === null) continue;
      if (key === 'text') node.textContent = value;
      else node.setAttribute(key, String(value));
    }
    return node;
  }
  function appendChildren(node, children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      if (Array.isArray(child)) appendChildren(node, child);
      else if (child instanceof Node) node.appendChild(child);
      else node.appendChild(document.createTextNode(String(child)));
    }
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function fmtNum(value, digits) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const rounded = Number(n.toFixed(digits === undefined ? 2 : digits));
    return rounded.toLocaleString(A.lang === 'ru' ? 'ru-RU' : 'en-GB', { maximumFractionDigits: digits === undefined ? 2 : digits });
  }
  function fmtHz(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    if (n >= 1000) return `${fmtNum(n / 1000, 2)} ${T('unitKhz')}`;
    return `${fmtNum(n, 1)} ${T('unitHz')}`;
  }
  function fmtGain(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    const sign = n > 0 ? '+' : '';
    return `${sign}${fmtNum(n, 2)} ${T('unitDb')}`;
  }
  function fmtDelay(value) { return `${fmtNum(value, 2)} ${T('unitMs')}`; }
  function visibleOutputs() {
    return A.draft ? A.draft.outputs.filter((item) => item.output >= 1 && item.output <= CHANNEL_COUNT) : [];
  }
  function outputOf(n) {
    if (!Number.isInteger(Number(n)) || Number(n) < 1 || Number(n) > CHANNEL_COUNT) return null;
    return A.draft ? A.draft.outputs.find((item) => item.output === Number(n)) || null : null;
  }
  function outputName(o) { return (o.name || '').trim() || T('outputDefault', { n: o.output }); }

  function rangeShort(o) {
    const r = o.range || { kind: 'full' };
    const low = filterShort(r.low_type || 'linkwitz_riley', r.low_order || 4);
    const high = filterShort(r.high_type || 'linkwitz_riley', r.high_order || 4);
    if (r.kind === 'lowpass') return `${T('rangeTo', { value: fmtHz(r.high_hz) })} · ${high}`;
    if (r.kind === 'highpass') return `${T('rangeFrom', { value: fmtHz(r.low_hz) })} · ${low}`;
    if (r.kind === 'bandpass') return `${T('rangeBetween', { low: fmtHz(r.low_hz), high: fmtHz(r.high_hz) })} · ${low}/${high}`;
    return T('fullRange');
  }
  function sourceShort(source) { return source === 'sum' ? T('sourceSumShort') : (source || '—'); }
  function templateName(id) {
    const key = `base.${id}.name`;
    if (hasString(key)) return T(key);
    const found = A.state && A.state.catalog && A.state.catalog.ok ? A.state.catalog.data.templates.find((item) => item.id === id) : null;
    return found && found.title ? found.title : id;
  }
  function templateDesc(id) { const key = `base.${id}.desc`; return hasString(key) ? T(key) : ''; }

  // Add unit keys after both dictionaries are defined (kept separate for readability).
  STR.ru.unitDb = 'дБ'; STR.en.unitDb = 'dB'; STR.ru.unitMs = 'мс'; STR.en.unitMs = 'ms';
  STR.ru.languageLabel = 'Язык страницы'; STR.en.languageLabel = 'Page language';
  STR.ru.crossoverLabel = 'Кроссовер: тип и порядок';
  STR.en.crossoverLabel = 'Crossover: type and order';
  STR.ru.crossoverHint = 'LR — Линквиц–Райли, BW — Баттерворт. Крутизна указана в дБ на октаву; для полного диапазона фильтры не применяются.';
  STR.en.crossoverHint = 'LR is Linkwitz–Riley, BW is Butterworth. Slope is shown in dB per octave; no filters are applied to a full-range output.';
  STR.ru.lowFilterLabel = 'Срез НЧ'; STR.en.lowFilterLabel = 'High-pass edge';
  STR.ru.highFilterLabel = 'Срез ВЧ'; STR.en.highFilterLabel = 'Low-pass edge';
  STR.ru.filterTypeAria = 'Тип фильтра: {edge}'; STR.en.filterTypeAria = 'Filter type: {edge}';
  STR.ru.filterOrderAria = 'Порядок фильтра: {edge}'; STR.en.filterOrderAria = 'Filter order: {edge}';
  STR.ru.orderSuffix = 'порядок'; STR.en.orderSuffix = 'order';
  STR.ru.orderFieldLabel = 'Порядок'; STR.en.orderFieldLabel = 'Order';
  STR.ru.filterTypeLabel = 'Тип фильтра'; STR.en.filterTypeLabel = 'Filter type';
  STR.ru.filterFamilyLinkwitzRiley = 'Линквиц–Райли (LR)'; STR.en.filterFamilyLinkwitzRiley = 'Linkwitz–Riley (LR)';
  STR.ru.filterFamilyButterworth = 'Баттерворт (BW)'; STR.en.filterFamilyButterworth = 'Butterworth (BW)';
  STR.ru.slopeUnit = 'дБ/окт'; STR.en.slopeUnit = 'dB/oct';
  STR.ru.eqLabel = 'Параметрический эквалайзер (PEQ)';
  STR.en.eqLabel = 'Parametric equalizer (PEQ)';
  STR.ru.eqHint = 'До 10 полос на выход. Полоса с усилением 0 дБ сохраняется, но не меняет АЧХ.';
  STR.en.eqHint = 'Up to 10 bands per output. A band at 0 dB gain is kept but does not change the response.';
  STR.ru.eqEmpty = 'PEQ-полос пока нет.';
  STR.en.eqEmpty = 'No PEQ bands yet.';
  STR.ru.addEq = 'Добавить полосу'; STR.en.addEq = 'Add band';
  STR.ru.eqBandTitle = 'Полоса {n}'; STR.en.eqBandTitle = 'Band {n}';
  STR.ru.eqEnableAria = 'Включить полосу {n}'; STR.en.eqEnableAria = 'Enable band {n}';
  STR.ru.eqTypeAria = 'Тип полосы {n}'; STR.en.eqTypeAria = 'Band {n} type';
  STR.ru.eqFrequency = 'Частота'; STR.en.eqFrequency = 'Frequency';
  STR.ru.eqGain = 'Усиление'; STR.en.eqGain = 'Gain';
  STR.ru.eqQ = 'Добротность Q'; STR.en.eqQ = 'Quality factor Q';
  STR.ru.removeEq = 'Удалить полосу {n}'; STR.en.removeEq = 'Remove band {n}';
  STR.ru.eqPeaking = 'Пик'; STR.en.eqPeaking = 'Peaking';
  STR.ru.eqLowshelf = 'Низкая полка'; STR.en.eqLowshelf = 'Low shelf';
  STR.ru.eqHighshelf = 'Высокая полка'; STR.en.eqHighshelf = 'High shelf';
  STR.ru.compressorLabel = 'Компрессор'; STR.en.compressorLabel = 'Compressor';
  STR.ru.compressorHint = 'Выравнивает громкие места после фильтров и PEQ, перед штатным лимитером выхода. Порог зависит от уровня записи — проверяйте на слух.';
  STR.en.compressorHint = 'Evens out loud passages after the filters and PEQ, ahead of the output limiter. The threshold depends on your recording level — verify by ear.';
  STR.ru.compressorEnabled = 'Компрессор включён'; STR.en.compressorEnabled = 'Compressor enabled';
  STR.ru.compressorOff = 'Компрессор выключен для этого выхода.'; STR.en.compressorOff = 'Compressor is off for this output.';
  STR.ru.compressorThreshold = 'Порог'; STR.en.compressorThreshold = 'Threshold';
  STR.ru.compressorRatio = 'Степень сжатия'; STR.en.compressorRatio = 'Ratio';
  STR.ru.compressorAttack = 'Атака'; STR.en.compressorAttack = 'Attack';
  STR.ru.compressorRelease = 'Восстановление'; STR.en.compressorRelease = 'Release';
  STR.ru.compressorMakeup = 'Компенсация усиления'; STR.en.compressorMakeup = 'Make-up gain';
  STR.ru.compressorFloor = 'Ниже порога сигнал не сжимается; выше — усиливается меньше, чем входной уровень.';
  STR.en.compressorFloor = 'Below the threshold the signal is not compressed; above it the output rises more slowly than the input.';
  STR.ru.eqAdded = 'Добавлена полоса PEQ.';
  STR.en.eqAdded = 'PEQ band added.';
  STR.ru.moreEq = 'Добавлено полос: {n}.';
  STR.ru['v.eqLimit'] = 'На выходе может быть не более 10 полос PEQ.';
  STR.en['v.eqLimit'] = 'An output can have at most 10 PEQ bands.';
  STR.ru['v.eqFrequency'] = 'Частота PEQ должна быть от 20 до 20000 Гц.';
  STR.en['v.eqFrequency'] = 'PEQ frequency must be between 20 and 20000 Hz.';
  STR.ru['v.eqNyquist'] = 'Частота PEQ должна быть ниже половины частоты дискретизации.';
  STR.en['v.eqNyquist'] = 'PEQ frequency must be below half the sample rate.';
  STR.ru['v.eqGain'] = 'Усиление PEQ должно быть от −24 до +24 дБ.';
  STR.en['v.eqGain'] = 'PEQ gain must be between −24 and +24 dB.';
  STR.ru['v.eqQ'] = 'Добротность Q должна быть от 0,1 до 20.';
  STR.en['v.eqQ'] = 'Quality factor Q must be between 0.1 and 20.';
  STR.ru['v.eqType'] = 'Выберите допустимый тип полосы PEQ.';
  STR.en['v.eqType'] = 'Choose a supported PEQ band type.';
  STR.ru['v.threshold'] = 'Порог должен быть от −60 до 0 дБ.';
  STR.en['v.threshold'] = 'Threshold must be between −60 and 0 dB.';
  STR.ru['v.ratio'] = 'Степень сжатия должна быть от 1 до 20.';
  STR.en['v.ratio'] = 'Ratio must be between 1 and 20.';
  STR.ru['v.attack'] = 'Атака должна быть от 0,1 до 1000 мс.';
  STR.en['v.attack'] = 'Attack must be between 0.1 and 1000 ms.';
  STR.ru['v.release'] = 'Восстановление должно быть от 1 до 5000 мс.';
  STR.en['v.release'] = 'Release must be between 1 and 5000 ms.';
  STR.ru['v.makeup'] = 'Компенсация усиления должна быть от −24 до +24 дБ.';
  STR.en['v.makeup'] = 'Make-up gain must be between −24 and +24 dB.';
  STR.ru['v.filterType'] = 'Выберите тип фильтра из списка.';
  STR.en['v.filterType'] = 'Choose a filter type from the list.';
  STR.ru['v.filterOrder'] = 'Выберите допустимый порядок: LR — чётный от 2 до 16, BW — от 1 до 16.';
  STR.en['v.filterOrder'] = 'Choose a supported order: LR even from 2 to 16, BW from 1 to 16.';
  STR.ru['v.rangeNyquist'] = 'Частота среза должна быть ниже половины частоты дискретизации.';
  STR.en['v.rangeNyquist'] = 'Cutoff frequency must be below half the sample rate.';
  STR.ru['v.outputsRequired'] = 'Оставьте включённым хотя бы один выход.';
  STR.en['v.outputsRequired'] = 'Keep at least one output enabled.';

  // Live controls, editable response points and the output inspector.
  STR.ru.signalFootHint = 'Нажмите на выход, чтобы выбрать его и настроить справа.';
  STR.en.signalFootHint = 'Select an output to edit its settings on the right.';
  STR.ru.liveLabel = 'LIVE · активный звук'; STR.en.liveLabel = 'LIVE · active sound';
  STR.ru.liveConnecting = 'Подключаюсь к CamillaDSP…'; STR.en.liveConnecting = 'Connecting to CamillaDSP…';
  STR.ru.liveReady = 'LIVE · активный звук'; STR.en.liveReady = 'LIVE · active sound';
  STR.ru.liveUnavailable = 'LIVE недоступен'; STR.en.liveUnavailable = 'LIVE unavailable';
  STR.ru.liveTest = 'ТЕСТ · {s} с'; STR.en.liveTest = 'TEST · {s} s';
  STR.ru.liveHint = 'Уровни, Mute и тест каждого канала управляют звуком прямо сейчас. Mute и тест не сохраняются в проекте.'; STR.en.liveHint = 'Levels and each channel’s Mute and Test control the sound right now. Mute and test are never saved in the project.';
  STR.ru.liveNoChannel = 'Нет активного физического канала'; STR.en.liveNoChannel = 'No active physical channel';
  STR.ru.liveRms = 'Уровень сигнала OUT {n}, RMS'; STR.en.liveRms = 'Signal level of OUT {n}, RMS';
  STR.ru.levelShort = 'УРОВЕНЬ'; STR.en.levelShort = 'LEVEL';
  STR.ru.livePeak = 'пик {peak}'; STR.en.livePeak = 'peak {peak}';
  STR.ru.noSignal = 'нет сигнала'; STR.en.noSignal = 'no signal';
  STR.ru.testShort = 'ТЕСТ'; STR.en.testShort = 'TEST';
  STR.ru.dbfs = 'дБFS'; STR.en.dbfs = 'dBFS';
  STR.ru.muteLabel = 'Mute входа {lane}'; STR.en.muteLabel = 'Mute input {lane}';
  STR.ru.unmuteLabel = 'Снять Mute со входа {lane}'; STR.en.unmuteLabel = 'Unmute input {lane}';
  STR.ru.muteOutputLabel = 'Mute выхода {n}'; STR.en.muteOutputLabel = 'Mute output {n}';
  STR.ru.unmuteOutputLabel = 'Снять Mute с выхода {n}'; STR.en.unmuteOutputLabel = 'Unmute output {n}';
  STR.ru.muteAction = 'Mute'; STR.en.muteAction = 'Mute';
  STR.ru.unmuteAction = 'Включить звук'; STR.en.unmuteAction = 'Unmute';
  STR.ru.testStart = 'Пустить безопасный шум во все включённые выходы'; STR.en.testStart = 'Send safe test noise to all enabled outputs';
  STR.ru.testStartOutput = 'Проверить выход {n} тестовым шумом'; STR.en.testStartOutput = 'Test output {n} with signal generator noise';
  STR.ru.testStartInput = 'Проверить вход {lane} тестовым шумом'; STR.en.testStartInput = 'Test input {lane} with signal generator noise';
  STR.ru.testCancel = 'Остановить текущий тест'; STR.en.testCancel = 'Stop the current test';
  STR.ru.testAction = 'Тест'; STR.en.testAction = 'Test';
  STR.ru.testMeter = 'ТЕСТ · {s} с'; STR.en.testMeter = 'TEST · {s} s';
  STR.ru.testStop = 'Стоп'; STR.en.testStop = 'Stop';
  STR.ru.testSpec = 'Белый шум −40 дБFS, 2,2 секунды, только ограничитель на выходе.'; STR.en.testSpec = '−40 dBFS white noise for 2.2 seconds, with only the output limiter engaged.';
  STR.ru.testStarting = 'Запуск теста…'; STR.en.testStarting = 'Starting test…';
  STR.ru.testDisabledOther = 'Сначала дождитесь окончания текущего теста.'; STR.en.testDisabledOther = 'Wait for the current test to finish first.';
  STR.ru.testNoOutputs = 'Нет включённых выходов для тестового сигнала.'; STR.en.testNoOutputs = 'There are no enabled outputs for the test signal.';
  STR.ru.runtimeOffline = 'CamillaDSP недоступна — LIVE-управление временно выключено.'; STR.en.runtimeOffline = 'CamillaDSP is unavailable — LIVE controls are temporarily disabled.';
  STR.ru['err.CAMILLA_UNAVAILABLE'] = 'CamillaDSP не запущен или не отвечает. LIVE-управление недоступно, сохранённые схемы не изменены.'; STR.en['err.CAMILLA_UNAVAILABLE'] = 'CamillaDSP is not running or is not responding. LIVE controls are unavailable; saved schemes are unchanged.';
  STR.ru['err.TEST_ACTIVE'] = 'Сначала остановите текущий тестовый сигнал.'; STR.en['err.TEST_ACTIVE'] = 'Stop the current test signal first.';
  STR.ru['err.TEST_BUSY'] = 'Предыдущий тест ещё завершается. Подождите пару секунд.'; STR.en['err.TEST_BUSY'] = 'The previous test is still finishing. Wait a moment.';
  STR.ru['err.TEST_RESTORE_FAILED'] = 'Не удалось вернуть исходный звук после теста. Проверьте громкость и при необходимости остановите звук в Volumio.'; STR.en['err.TEST_RESTORE_FAILED'] = 'Could not restore the original sound after the test. Check the volume and stop playback in Volumio if necessary.';
  STR.ru['err.TEST_RESTORE_CONFLICT'] = 'Схема изменилась во время теста; исходный звук не восстановлен автоматически. Примените схему заново.'; STR.en['err.TEST_RESTORE_CONFLICT'] = 'The scheme changed during the test, so the original sound was not restored automatically. Apply the scheme again.';
  STR.ru['err.CAMILLA_COMMAND_FAILED'] = 'CamillaDSP не приняла LIVE-команду.'; STR.en['err.CAMILLA_COMMAND_FAILED'] = 'CamillaDSP rejected the LIVE command.';
  STR.ru.eqDragHint = 'Тяните точку на графике: влево-вправо — частота, вверх-вниз — усиление. Точные значения можно ввести в полях полос ниже.'; STR.en.eqDragHint = 'Drag a point on the graph: left/right for frequency, up/down for gain. You can also enter exact values in the band fields below.';
  STR.ru.eqHandle = 'Полоса {n}, {freq} Гц, {gain} дБ. Тяните за точку.'; STR.en.eqHandle = 'Band {n}, {freq} Hz, {gain} dB. Drag the point.';
  STR.ru.eqHandleSelected = 'Полоса {n}: {freq} Гц, {gain} дБ. {type}.'; STR.en.eqHandleSelected = 'Band {n}: {freq} Hz, {gain} dB. {type}.';
  STR.ru.eqGraphLabel = 'Расчётная АЧХ выхода {n} с точками PEQ'; STR.en.eqGraphLabel = 'Calculated response of output {n} with PEQ handles';
  STR.ru.schemeDelete = 'Удалить'; STR.en.schemeDelete = 'Delete';
  STR.ru.deleteSchemeAria = 'Удалить схему «{name}» из библиотеки'; STR.en.deleteSchemeAria = 'Delete “{name}” from the library';
  STR.ru.schemeExport = 'Экспорт'; STR.en.schemeExport = 'Export';
  STR.ru.exportSchemeAria = 'Экспортировать схему «{name}», ревизия {rev}, в JSON'; STR.en.exportSchemeAria = 'Export “{name}”, revision {rev}, as JSON';
  STR.ru.exportSchemeTitle = 'Скачать одну схему в JSON. Несохранённые правки в файл не входят.'; STR.en.exportSchemeTitle = 'Download one scheme as JSON. Unsaved edits are not included.';
  STR.ru.exportedToast = 'Сохранённая ревизия {rev} схемы «{name}» экспортирована в JSON.'; STR.en.exportedToast = 'Saved revision {rev} of “{name}” was exported as JSON.';
  STR.ru.exportedDirtyToast = 'Сохранённая ревизия {rev} экспортирована. Несохранённые правки в файл не вошли.'; STR.en.exportedDirtyToast = 'Saved revision {rev} was exported. Unsaved edits were not included.';
  STR.ru.transferTitle = 'Экспорт и импорт'; STR.en.transferTitle = 'Export and import';
  STR.ru.transferHint = 'Экспорт сохраняет одну схему в JSON. Импорт создаёт из файла новую схему и не заменяет существующие; звук при этом не меняется. Файлы проектов SigmaDSP и SigmaStudio не поддерживаются.'; STR.en.transferHint = 'Export saves one scheme as JSON. Import adds a new scheme from that file without replacing existing ones; live sound is not changed. SigmaDSP and SigmaStudio projects are not supported.';
  STR.ru.schemeImport = 'Импортировать схему…'; STR.en.schemeImport = 'Import scheme…';
  STR.ru.importing = 'Импортирую схему…'; STR.en.importing = 'Importing scheme…';
  STR.ru.importedToast = 'Схема «{name}» импортирована как новая (ревизия {rev}). Звук не изменён — проверьте её перед применением.'; STR.en.importedToast = '“{name}” was imported as a new scheme (revision {rev}). Sound is unchanged — review it before applying.';
  STR.ru.importNotJson = 'Выберите файл .json, экспортированный из библиотеки DSP Studio.'; STR.en.importNotJson = 'Choose a .json file exported from the DSP Studio library.';
  STR.ru.importTooLarge = 'Файл слишком большой для импорта одной схемы (максимум {limit} КБ).'; STR.en.importTooLarge = 'The file is too large for a single-scheme import (maximum {limit} KiB).';
  STR.ru.importInvalidJson = 'Не удалось прочитать JSON. Файл не импортирован; звук не изменён.'; STR.en.importInvalidJson = 'Could not read the JSON. Nothing was imported; live sound is unchanged.';
  STR.ru.deleteSchemeTitle = 'Удалить схему из библиотеки?'; STR.en.deleteSchemeTitle = 'Delete this scheme from the library?';
  STR.ru.deleteSchemeBody = 'Схема «{name}» (ревизия {rev}) исчезнет из «Моих схем». Её больше нельзя будет открыть или применить.'; STR.en.deleteSchemeBody = '“{name}” (revision {rev}) will disappear from My schemes. You will no longer be able to open or apply it.';
  STR.ru.deleteSchemePlaying = 'Сейчас она играет: звук продолжится, но вернуть схему из библиотеки будет нельзя.'; STR.en.deleteSchemePlaying = 'It is playing now: the sound will continue, but you will not be able to get the scheme back from the library.';
  STR.ru.deleteSchemeDraft = 'Несохранённые правки этого черновика тоже будут потеряны.'; STR.en.deleteSchemeDraft = 'Unsaved edits in this draft will be lost as well.';
  STR.ru.deleteSchemeConfirm = 'Удалить схему'; STR.en.deleteSchemeConfirm = 'Delete scheme';
  STR.ru.deletingScheme = 'Удаляю схему…'; STR.en.deletingScheme = 'Deleting scheme…';
  STR.ru.deletedSchemeToast = 'Схема «{name}» удалена из библиотеки.'; STR.en.deletedSchemeToast = '“{name}” was deleted from the library.';
  STR.ru.removeEqTitle = 'Удалить полосу эквалайзера?'; STR.en.removeEqTitle = 'Remove this equalizer band?';
  STR.ru.removeEqBody = 'Удалить полосу {n} ({summary}) из PEQ выхода «{name}»? Изменение останется в черновике до сохранения.'; STR.en.removeEqBody = 'Remove band {n} ({summary}) from the PEQ of “{name}”? The change stays in the draft until you save it.';
  STR.ru.removeEqConfirm = 'Удалить полосу'; STR.en.removeEqConfirm = 'Remove band';
  STR.ru.copyEyebrow = 'КОПИРОВАНИЕ НАСТРОЕК'; STR.en.copyEyebrow = 'COPY SETTINGS';
  STR.ru.copyTitle = 'На какие выходы скопировать?'; STR.en.copyTitle = 'Copy to which outputs?';
  STR.ru.copyButton = 'Копировать настройки на другие выходы…'; STR.en.copyButton = 'Copy settings to other outputs…';
  STR.ru.copyIntro = 'Выход «{name}» → выберите получателей. Будут скопированы диапазон и кроссовер, PEQ, компрессор, усиление, задержка и полярность. Имена, источники и включение получателей сохранятся.'; STR.en.copyIntro = 'From “{name}” → choose the recipients. Frequency range and crossover, PEQ, compressor, gain, delay and polarity will be copied. Recipients keep their names, input sources and enabled state.';
  STR.ru.copyEnabled = 'включён'; STR.en.copyEnabled = 'enabled';
  STR.ru.copyDisabled = 'выключен'; STR.en.copyDisabled = 'disabled';
  STR.ru.copyTargetAria = 'Скопировать настройки на выход {n}: {name}'; STR.en.copyTargetAria = 'Copy settings to output {n}: {name}';
  STR.ru.copySummaryNone = 'Ничего не выбрано.'; STR.en.copySummaryNone = 'Nothing selected.';
  STR.ru.copySummaryCount = 'Выбрано: {count}. Настройки звука получателей будут заменены.'; STR.en.copySummaryCount = 'Selected: {count}. The recipients’ sound settings will be overwritten.';
  STR.ru.copyConfirm = 'Скопировать настройки'; STR.en.copyConfirm = 'Copy settings';
  STR.ru.copyToast = 'Настройки выхода «{name}» скопированы. Получателей: {count}. Сохраните ревизию, чтобы закрепить изменения.'; STR.en.copyToast = 'Settings of “{name}” were copied. Recipients: {count}. Save the revision to keep these changes.';
  STR.ru.copyIntro = 'Выход «{name}» → отметьте параметры и выходы-получатели.'; STR.en.copyIntro = 'From “{name}” → choose the settings and recipient outputs.';
  STR.ru.copyIntro = 'Выход «{name}» → отметьте параметры и выходы.'; STR.en.copyIntro = 'From “{name}” → choose settings and outputs.';
  STR.ru.copyFieldsLabel = 'Что скопировать'; STR.en.copyFieldsLabel = 'What to copy';
  STR.ru.copySummaryNoFields = 'Выберите хотя бы один параметр.'; STR.en.copySummaryNoFields = 'Choose at least one setting.';
  STR.ru.copySummaryTargets = 'Выходов выбрано: {count}. Их отмеченные настройки будут заменены.'; STR.en.copySummaryTargets = 'Recipient outputs: {count}. Their selected settings will be replaced.';
  STR.ru.copyReqFields = 'Сначала выберите параметры для копирования.'; STR.en.copyReqFields = 'Choose the settings to copy first.';

  // Compact inspector: an at-a-glance overview, with each section edited in
  // its own instrument-style dialog. No value is committed outside the draft.
  STR.ru.settingsOverview = 'Настройки выхода'; STR.en.settingsOverview = 'Output settings';
  STR.ru.settingsOverviewHint = 'Краткая сводка. Нажмите на раздел, чтобы открыть его параметры.'; STR.en.settingsOverviewHint = 'An at-a-glance summary. Select a section to edit its settings.';
  STR.ru.openSection = 'Открыть раздел «{section}»: {summary}. {state}'; STR.en.openSection = 'Open “{section}”: {summary}. {state}';
  STR.ru.sectionEyebrow = 'OUT {n} · НАСТРОЙКА'; STR.en.sectionEyebrow = 'OUT {n} · SETTINGS';
  STR.ru.sectionSave = 'Сохранить'; STR.en.sectionSave = 'Save';
  STR.ru.sectionDraftNote = '«Сохранить» внесёт изменения в черновик схемы. Звук изменится только после сохранения и применения схемы.'; STR.en.sectionDraftNote = '“Save” writes these edits into the scheme draft. Sound changes only after you save and apply the scheme.';
  STR.ru.sectionApplied = 'Изменения внесены в черновик схемы.'; STR.en.sectionApplied = 'Changes added to the scheme draft.';
  STR.ru.sectionCanceled = 'Изменения отменены.'; STR.en.sectionCanceled = 'Changes discarded.';
  STR.ru.cancelChanges = 'Отменить'; STR.en.cancelChanges = 'Cancel';
  STR.ru.cancelChangesTitle = 'Отменить изменения в схеме?'; STR.en.cancelChangesTitle = 'Cancel changes to the scheme?';
  STR.ru.cancelChangesBody = 'Все несохранённые правки будут отменены. Черновик вернётся к сохранённой ревизии {rev}.'; STR.en.cancelChangesBody = 'All unsaved edits will be discarded. The draft will return to saved revision {rev}.';
  STR.ru.cancelChangesConfirm = 'Отменить изменения'; STR.en.cancelChangesConfirm = 'Discard changes';
  STR.ru.draftCanceled = 'Несохранённые изменения отменены.'; STR.en.draftCanceled = 'Unsaved changes discarded.';
  STR.ru.sectionRange = 'Диапазон и фильтры'; STR.en.sectionRange = 'Range & filters';
  STR.ru.sectionRangeDesc = 'Полоса пропускания и фильтры на её границах.'; STR.en.sectionRangeDesc = 'Passband and filters on its low and high edges.';
  STR.ru.sectionEq = 'Эквалайзер'; STR.en.sectionEq = 'Equalizer';
  STR.ru.sectionEqDesc = 'Коррекция АЧХ параметрическими полосами PEQ.'; STR.en.sectionEqDesc = 'Shape the response with parametric PEQ bands.';
  STR.ru.sectionComp = 'Компрессор'; STR.en.sectionComp = 'Compressor';
  STR.ru.sectionCompDesc = 'Автоматическое выравнивание громких мест сигнала.'; STR.en.sectionCompDesc = 'Automatically even out louder passages of the signal.';
  STR.ru.sectionGain = 'Усиление'; STR.en.sectionGain = 'Gain';
  STR.ru.sectionGainDesc = 'Общий уровень этого выхода после обработки.'; STR.en.sectionGainDesc = 'The overall level of this output after processing.';
  STR.ru.sectionDelay = 'Задержка'; STR.en.sectionDelay = 'Delay';
  STR.ru.sectionDelayDesc = 'Временная задержка для выравнивания каналов.'; STR.en.sectionDelayDesc = 'Time delay for aligning channels.';
  STR.ru.sectionPolarity = 'Полярность'; STR.en.sectionPolarity = 'Polarity';
  STR.ru.sectionPolarityDesc = 'Фаза сигнала на этом выходе.'; STR.en.sectionPolarityDesc = 'Signal phase at this output.';
  STR.ru.eqBandCount = 'Полос: {count}'; STR.en.eqBandCount = 'Bands: {count}';
  STR.ru.eqEnabledCount = 'включено {count}'; STR.en.eqEnabledCount = '{count} on';
  STR.ru.eqNoBands = 'Нет полос'; STR.en.eqNoBands = 'No bands';
  STR.ru.sectionStateOn = 'Включён'; STR.en.sectionStateOn = 'On';
  STR.ru.sectionStateOff = 'Выключен'; STR.en.sectionStateOff = 'Off';
  STR.ru.sectionStateOutputOff = 'Выход выключен'; STR.en.sectionStateOutputOff = 'Output off';
  STR.ru.backToScheme = 'К схеме'; STR.en.backToScheme = 'To scheme';
  STR.ru.backToSchemeAria = 'К схеме. Сейчас настраивается выход {n} — {name}.'; STR.en.backToSchemeAria = 'Back to scheme. Now editing output {n} — {name}.';
  STR.ru.compSummaryOn = 'Вкл · порог {threshold} дБ · {ratio}:1'; STR.en.compSummaryOn = 'On · threshold {threshold} dB · {ratio}:1';
  STR.ru.compSummaryOff = 'Выключен'; STR.en.compSummaryOff = 'Off';
  STR.ru.eqSettingsGraphLabel = 'Расчётная АЧХ PEQ выхода {n}'; STR.en.eqSettingsGraphLabel = 'Calculated PEQ response of output {n}';
  STR.ru.eqSettingsHint = 'Точки на графике можно перетаскивать: влево и вправо меняется частота, вверх и вниз — усиление. Точные значения введите в полях ниже.'; STR.en.eqSettingsHint = 'Drag a point: left and right change frequency, up and down change gain. Enter exact values in the fields below.';
  STR.ru.compressorGraphLabel = 'Расчётная характеристика компрессора: уровень входа и выхода в дБ'; STR.en.compressorGraphLabel = 'Calculated compressor curve: input and output level in dB';
  STR.ru.compressorInputAxis = 'Вход, дБ'; STR.en.compressorInputAxis = 'Input, dB';
  STR.ru.compressorOutputAxis = 'Выход, дБ'; STR.en.compressorOutputAxis = 'Output, dB';
  STR.ru.compressorCurve = 'Расчётная кривая'; STR.en.compressorCurve = 'Calculated curve';
  STR.ru.compressorUnity = 'Без сжатия'; STR.en.compressorUnity = 'Unity';
  STR.ru.compressorThresholdMark = 'Порог {value} дБ'; STR.en.compressorThresholdMark = 'Threshold {value} dB';
  STR.ru.compressorSettingsHint = 'Ниже порога уровень проходит без сжатия. Выше порога выход растёт медленнее входа; компенсация поднимает всю кривую.'; STR.en.compressorSettingsHint = 'Below the threshold the level passes unchanged. Above it the output rises more slowly than the input; make-up lifts the whole curve.';
  STR.ru.rangeGraphLabel = 'Расчётная АЧХ фильтров диапазона выхода {n}'; STR.en.rangeGraphLabel = 'Calculated range-filter response of output {n}';
  STR.ru.rangeGraphHint = 'Это отклик только фильтров диапазона. PEQ, усиление и компенсация компрессора учитываются в общей АЧХ на главном экране.'; STR.en.rangeGraphHint = 'This is the response of the range filters only. PEQ, gain and compressor make-up appear in the main response overview.';
  STR.ru.gainReadoutLabel = 'Уровень выхода'; STR.en.gainReadoutLabel = 'Output level';
  STR.ru.delayReadoutLabel = 'Задержка выхода'; STR.en.delayReadoutLabel = 'Output delay';
  STR.ru.delayGraphLabel = 'Шкала задержки от 0 до 20 миллисекунд'; STR.en.delayGraphLabel = 'Delay ruler from 0 to 20 milliseconds';
  STR.ru.delayGraphNote = 'Задержка применяется к этому выходу после усиления.'; STR.en.delayGraphNote = 'Delay is applied to this output after gain.';
  STR.ru.delayGraphNow = '{ms} мс'; STR.en.delayGraphNow = '{ms} ms';
  STR.ru.delayGraphInput = 'Вход'; STR.en.delayGraphInput = 'Input';
  STR.ru.delayGraphOutput = 'Выход'; STR.en.delayGraphOutput = 'Output';
  STR.ru.polarityGraphLabel = 'Обычная и инвертированная фаза сигнала'; STR.en.polarityGraphLabel = 'Normal and inverted signal phase';
  STR.ru.polarityNormalDesc = 'Фаза совпадает со входом.'; STR.en.polarityNormalDesc = 'Phase matches the input.';
  STR.ru.polarityInvertedDesc = 'Фаза сигнала повёрнута на 180°.'; STR.en.polarityInvertedDesc = 'Signal phase is turned by 180°.';
  STR.ru.polarityGraphHint = 'Яркая линия показывает выбранную полярность. Инверсия меняет знак сигнала, а не его громкость.'; STR.en.polarityGraphHint = 'The bright line shows the selected polarity. Inversion flips the signal’s sign, not its volume.';
  STR.ru.inputLevelLabel = 'RMS входа'; STR.en.inputLevelLabel = 'Input RMS';
  STR.ru.inputRateHz = '{rate} Гц'; STR.en.inputRateHz = '{rate} Hz';
  STR.ru.inputRateKhz = '{rate} кГц'; STR.en.inputRateKhz = '{rate} kHz';
  STR.ru.inputFormat = '{rate} · {bits} бит'; STR.en.inputFormat = '{rate} · {bits} bit';
  STR.ru.inputFormatFloat = '{rate} · {bits} бит float'; STR.en.inputFormatFloat = '{rate} · {bits} bit float';
  STR.ru.inputBits = '{bits} бит'; STR.en.inputBits = '{bits} bit';
  STR.ru.inputUnknown = 'формат не сообщён'; STR.en.inputUnknown = 'format not reported';
  STR.ru.inputTestSource = 'тестовый генератор'; STR.en.inputTestSource = 'test generator';
  STR.ru.schemeNameLabel = 'Название схемы'; STR.en.schemeNameLabel = 'Scheme name';
  STR.ru.schemeInfoEdit = 'Изменить название и заметку схемы'; STR.en.schemeInfoEdit = 'Edit scheme name and note';
  STR.ru.schemeNamePlaceholder = 'Например: Салон, базовая настройка'; STR.en.schemeNamePlaceholder = 'For example: Cabin, baseline tuning';
  STR.ru.outputNameTitle = 'Имя выхода'; STR.en.outputNameTitle = 'Output name';
  STR.ru.outputNameEdit = 'Изменить имя выхода «{name}»'; STR.en.outputNameEdit = 'Edit output name “{name}”';
  STR.ru.outputNameHint = 'Имя появится в схеме сигнала и в списке выходов.'; STR.en.outputNameHint = 'The name appears in the signal map and output list.';
  STR.ru.inputTestLevel = 'ТЕСТ'; STR.en.inputTestLevel = 'TEST';
  STR.ru.liveActiveMeter = 'Уровень активного выхода'; STR.en.liveActiveMeter = 'Active output level';
  STR.ru.liveDisabledHint = 'Тест-шум доступен только для включённого выхода. Mute работает онлайн и не сохраняется в проекте.'; STR.en.liveDisabledHint = 'Test noise is available only for an enabled output. Mute works online and is not saved in the project.';
  STR.ru.liveOutputDisabled = 'Выход выключен в схеме: тест-шум недоступен.'; STR.en.liveOutputDisabled = 'This output is disabled in the scheme: test noise is unavailable.';
  STR.ru.liveSchemeOff = 'выключен в схеме'; STR.en.liveSchemeOff = 'disabled in scheme';
  STR.ru.liveNotApplied = 'ещё не применён'; STR.en.liveNotApplied = 'not applied yet';
  STR.ru['err.OUTPUT_DISABLED'] = 'Этот выход выключен в схеме; тест-шум для него недоступен.'; STR.en['err.OUTPUT_DISABLED'] = 'This output is disabled in the scheme; test noise is unavailable.';
  Object.assign(STR.ru, {
    outputQuality: 'Качество', qualityTitle: 'Качество вывода', qualitySave: 'Применить',
    qualityHint: 'Авто следует возможностям звуковой карты и формату источника. Повышение частоты не улучшает исходную запись; выбирайте максимум, который стабильно поддерживает устройство.',
    qualityRate: 'Частота дискретизации', qualityFormat: 'Формат вывода', qualityResampler: 'Качество ресемплера',
    qualityAuto: 'Авто (по возможностям устройства)', qualityBalanced: 'Balanced — сбалансированно',
    qualityAccurate: 'Accurate — точнее, больше CPU', qualityFast: 'Fast — быстрее, меньше CPU',
    qualityApplyHint: 'Изменения вступят в силу при следующей проверке и применении схемы, а не во время играющей музыки.', qualitySaved: 'Качество вывода сохранено. Подготовленные проверки нужно построить заново.',
    'err.PIN_SETUP_REQUIRED': 'Сначала задайте новый PIN в настройках плагина Volumio: Raspberry DSP Studio → «Рабочее место в локальной сети». Заводской PIN 0000 не действует.',
  });
  Object.assign(STR.en, {
    outputQuality: 'Quality', qualityTitle: 'Output quality', qualitySave: 'Apply',
    qualityHint: 'Auto follows the playback card and the source format. Upsampling does not improve the original recording; choose the highest setting the device reliably supports.',
    qualityRate: 'Sample rate', qualityFormat: 'Output format', qualityResampler: 'Resampler quality',
    qualityAuto: 'Auto (device capabilities)', qualityBalanced: 'Balanced', qualityAccurate: 'Accurate — more CPU',
    qualityFast: 'Fast — less CPU', qualityApplyHint: 'Changes take effect on the next review and apply, not on audio that is already playing.',
    qualitySaved: 'Output quality saved. Pending reviews must be prepared again.',
    'err.PIN_SETUP_REQUIRED': 'First set a new PIN in the Volumio plugin settings, in the Workbench section. The factory PIN 0000 is not accepted.',
  });
  Object.assign(STR.ru, {
    bypassPanelTitle: 'Живой байпас', bypassPanelHint: 'Отметьте нужные этапы и нажмите «Применить». До этого звук не меняется. Маршрут входа и защитный лимитер не обходятся.',
    bypassButtonIdle: 'Живой байпас: обработка активна. Открыть окно',
    bypassButtonActive: 'Живой байпас: в обход {count} из {total}. Открыть окно',
    bypassButtonCount: 'В обход: {count}',
    bypassSectionWarning: 'Обход: {count} из {total}. Эти ступени раздела сейчас не обрабатывают звук. Верните обработку кнопкой «Живой байпас» в настройках выхода.',
    bypassEnabledToast: 'Байпас включён: {name}. Звук изменён сразу.',
    bypassDisabledToast: 'Обработка возвращена: {name}.',
    bypassRestoredToast: 'Вся обработка выхода {n} возвращена.',
    bypassAllActive: 'Обработка активна', bypassCount: 'В обход: {count} из {total}', bypassChip: 'БАЙПАС {count}', bypassRestore: 'Вернуть всю обработку',
      bypassApply: 'Применить', bypassCancel: 'Отменить', bypassStagedNotice: 'Выбрано изменений: {count}. Нажмите «Применить» — звук плавно приглушится, изменится и вернётся. «Отменить» закроет окно без изменений.',
    bypassWillOn: 'Будет в обход', bypassWillOff: 'Обработка вернётся', bypassAppliedToast: 'Живой байпас применён. Изменений: {count}.',
    bypassSectionTitle: 'Байпас этапов',
    bypassDraftNote: 'Байпас под графиком действует на звук сразу. Правки параметров вступят в силу только после сохранения и применения схемы.',
    bypassNoNodes: 'В текущей конфигурации у этого этапа нет активной обработки — обходить нечего.',
    bypassUnavailable: 'Нет связи с CamillaDSP: живой байпас недоступен.', bypassCard: 'Обход: {count} из {total}',
    bypassBand: 'Полоса {n}', bypassHighpass: 'Срез ниже (ФВЧ)', bypassLowpass: 'Срез выше (ФНЧ)',
    bypassKindPeaking: 'полоса {n} · пик', bypassKindLowshelf: 'полоса {n} · низкая полка', bypassKindHighshelf: 'полоса {n} · высокая полка',
    bypassKindHighpass: 'полоса {n} · ФВЧ', bypassKindLowpass: 'полоса {n} · ФНЧ',
    bypassDangerNotice: 'ОПАСНО: выбран обход кроссовера. Полоса без фильтра пропустит в подключённый динамик весь диапазон — возможны громкий шум и повреждение твитера. Для применения потребуется отдельное подтверждение.',
    bypassConfirmTitle: 'ОПАСНО: обход кроссовера',
    bypassConfirmLead: 'Вы собираетесь отключить фильтры кроссовера. Это изменит звук немедленно: в динамик может попасть сигнал вне его рабочей полосы.',
    bypassConfirmConsequences: 'Без фильтра громкость и мощность на твитере резко вырастут даже при обычной музыке. Это может повредить твитер и усилитель. Убедитесь, что подключение безопасно, или отмените изменение.',
    bypassConfirmListLabel: 'Будет снята обработка кроссовера: {count}.',
    bypassConfirmCheck: 'Я понимаю опасность и хочу обойти кроссовер сейчас',
    bypassConfirmCancel: 'Отмена — оставить обработку',
    bypassConfirmSubmit: 'Всё равно обойти',
    'err.BYPASS_NODE_NOT_FOUND': 'Этот этап уже не активен в работающей конфигурации. Обновите состояние и повторите.',
    'err.CROSSOVER_BYPASS_CONFIRMATION_REQUIRED': 'Опасно: для обхода кроссовера нужно отдельное явное подтверждение. Обработка не изменена.',
    'err.SCHEME_IMPORT_INVALID': 'Файл не подходит. Импортируйте только JSON, экспортированный из библиотеки DSP Studio. Проекты SigmaDSP и SigmaStudio не поддерживаются; звук не изменён.',
    'err.FADER_UNAVAILABLE': 'Не удалось плавно приглушить звук: регулятор Main в CamillaDSP недоступен. Изменение не применено.',
    'err.FADE_RESTORE_FAILED': 'Схема применена, но автоматически вернуть прежнюю громкость не удалось: звук может оставаться приглушённым. Перезапустите CamillaDSP и проверьте громкость.',
  });
  Object.assign(STR.en, {
    bypassPanelTitle: 'Live bypass', bypassPanelHint: 'Select the stages you need, then choose Apply. Sound does not change until then. Input routing and the safety limiter are never bypassed.',
    bypassButtonIdle: 'Live bypass: processing active. Open the window',
    bypassButtonActive: 'Live bypass: {count} of {total} bypassed. Open the window',
    bypassButtonCount: 'Bypassed: {count}',
    bypassSectionWarning: 'Bypassed: {count} of {total}. These stages in this section are not processing sound now. Restore processing with “Live bypass” in the output settings.',
    bypassEnabledToast: 'Bypass on: {name}. Sound changed immediately.',
    bypassDisabledToast: 'Processing restored: {name}.',
    bypassRestoredToast: 'All processing on output {n} is restored.',
    bypassAllActive: 'Processing active', bypassCount: 'Bypassed: {count} of {total}', bypassChip: 'BYPASS {count}', bypassRestore: 'Restore all processing',
      bypassApply: 'Apply', bypassCancel: 'Cancel', bypassStagedNotice: 'Selected changes: {count}. Choose Apply: the sound is faded down, changed and faded back. Cancel closes the window without changes.',
    bypassWillOn: 'Will be bypassed', bypassWillOff: 'Will process again', bypassAppliedToast: 'Live bypass applied. Changes: {count}.',
     bypassSectionTitle: 'Stage bypass',
    bypassDraftNote: 'The bypass below the graph affects live sound immediately. Parameter edits take effect only after saving and applying the scheme.',
    bypassNoNodes: 'This stage has no active processing in the running configuration.', bypassUnavailable: 'CamillaDSP is offline: live bypass is unavailable.', bypassCard: 'Bypassed: {count} of {total}',
    bypassBand: 'Band {n}', bypassHighpass: 'Low-cut (high-pass)', bypassLowpass: 'High-cut (low-pass)',
    bypassKindPeaking: 'band {n} · peaking', bypassKindLowshelf: 'band {n} · low shelf', bypassKindHighshelf: 'band {n} · high shelf',
    bypassKindHighpass: 'band {n} · high-pass', bypassKindLowpass: 'band {n} · low-pass',
    bypassDangerNotice: 'DANGER: crossover bypass selected. Unfiltered full-range signal will reach the connected driver — loud noise and tweeter damage are possible. A separate confirmation is required to apply.',
    bypassConfirmTitle: 'DANGER: crossover bypass',
    bypassConfirmLead: 'You are about to disable the crossover filters. This changes the sound immediately: signal outside the driver’s working range may reach it.',
    bypassConfirmConsequences: 'Without the filter, tweeter level and power rise sharply even with ordinary music. This can damage the tweeter and amplifier. Make sure the connection is safe or cancel the change.',
    bypassConfirmListLabel: 'Crossover processing to be removed: {count}.',
    bypassConfirmCheck: 'I understand the danger and want to bypass the crossover now',
    bypassConfirmCancel: 'Cancel — keep processing',
    bypassConfirmSubmit: 'Bypass anyway',
    'err.BYPASS_NODE_NOT_FOUND': 'This stage is no longer active in the running configuration. Refresh the state and retry.',
    'err.CROSSOVER_BYPASS_CONFIRMATION_REQUIRED': 'Danger: bypassing a crossover requires a separate explicit confirmation. Processing was not changed.',
    'err.SCHEME_IMPORT_INVALID': 'This file is not supported. Import only JSON exported from the DSP Studio library. SigmaDSP and SigmaStudio projects are not supported; live sound was not changed.',
    'err.FADER_UNAVAILABLE': 'Could not fade the sound down: the Main fader in CamillaDSP is unavailable. The change was not applied.',
    'err.FADE_RESTORE_FAILED': 'The scheme was applied, but its previous volume could not be restored automatically and the sound may remain faded down. Restart CamillaDSP and check the volume.',
  });
  STR.ru.pairWhereBody = 'Откройте Volumio → Настройки → Плагины → Raspberry DSP Studio → «Рабочее место в локальной сети». Создайте новый PIN вручную или выберите автоматический. До этого вход в рабочее место заблокирован.';
  STR.en.pairWhereBody = 'Open Volumio → Settings → Plugins → Raspberry DSP Studio → “Workbench on this network”. Create a new PIN manually or choose automatic generation. Sign-in stays locked until then.';

  // ------------------------------- networking -------------------------------
  function apiError(code, message, status, data) { const e = new Error(message || code || 'error'); e.code = code || 'UNKNOWN'; e.status = status; e.data = data; return e; }
  async function api(path, payload, options) {
    const init = { method: payload === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { Accept: 'application/json' }, cache: 'no-store' };
    if (payload !== undefined) { init.headers['Content-Type'] = 'application/json'; if (A.csrf) init.headers['X-DSPStudio-CSRF'] = A.csrf; init.body = JSON.stringify(payload); }
    let response;
    try { response = await fetch(path, init); } catch (_) { throw apiError('NETWORK', T('networkError')); }
    let data = null;
    try { data = await response.json(); } catch (_) { /* handled as a protocol error below */ }
    if (!response.ok || !data || data.ok !== true) {
      const info = (data && data.error) || {};
      const err = apiError(info.code || (`HTTP_${response.status}`), info.message || T('unknownError'), response.status, data);
      if (data && data.error && data.error.rolled_back) err.rolled_back = true;
      if (response.status === 401 && path !== '/api/pair' && !(options && options.quietAuth)) {
        err.authExpired = true;
        expireToPair(data && data.language ? data.language : A.lang);
      }
      throw err;
    }
    return data;
  }
  function errorText(err) {
    const code = err && err.code ? String(err.code) : 'UNKNOWN';
    if (hasString(`err.${code}`)) return T(`err.${code}`);
    return (err && err.message) ? String(err.message) : T('unknownError');
  }
  function toast(message, type, duration) {
    const node = h('div', { class: `toast ${type || 'info'}`, role: type === 'error' ? 'alert' : 'status', text: message });
    $('toasts').appendChild(node);
    setTimeout(() => { if (node.parentNode) node.parentNode.removeChild(node); }, duration || (type === 'error' ? 7500 : 4300));
  }
  function toastError(err) { if (err && (err.authExpired || err.code === 'AUTH_REQUIRED')) return; toast(errorText(err), 'error'); }

  // ----------------------------- live audio state ----------------------------
  // These controls talk to the config CamillaDSP is playing, not to a draft.
  function runtimeOutput(n) {
    const outputs = A.runtime && Array.isArray(A.runtime.outputs) ? A.runtime.outputs : [];
    return outputs.find((item) => Number(item.logical) === Number(n)) || null;
  }
  function runtimeInput(lane) {
    const inputs = A.runtime && Array.isArray(A.runtime.inputs) ? A.runtime.inputs : [];
    return inputs.find((item) => item.lane === lane) || null;
  }
  function isInputMuted(lane) { const input = runtimeInput(lane); return Boolean(input && input.muted); }
  function outputSourceMuted(o) {
    if (!o || !o.enabled || !A.runtime || A.runtime.test) return false;
    if (o.source === 'sum') return isInputMuted('L') && isInputMuted('R');
    return (o.source === 'L' || o.source === 'R') && isInputMuted(o.source);
  }
  function runtimeReady() { return Boolean(A.runtime && A.runtime.connected); }
  function runtimeTest() { return A.runtime && A.runtime.test ? A.runtime.test : null; }
  function outputTestActive(n) { const test = runtimeTest(); return Boolean(test && test.kind === 'output' && Number(test.output) === Number(n)); }
  function inputTestActive(lane) { const test = runtimeTest(); return Boolean(test && test.kind === 'input' && test.input === lane); }
  function outputInTest(n) { const test = runtimeTest(); return Boolean(test && Array.isArray(test.outputs) && test.outputs.map(Number).includes(Number(n))); }
  function testBusyAt(target) { return Boolean(A.runtimeBusy && A.runtimeBusy.kind === 'test' && A.runtimeBusy.target === target); }
  function outputCanTest(n) {
    const draft = outputOf(n); const live = runtimeOutput(n);
    return Boolean(draft && draft.enabled && live && live.enabled !== false);
  }
  function inputCanTest(lane) {
    if (!runtimeInput(lane)) return false;
    return (A.draft && A.draft.outputs ? A.draft.outputs : []).some((o) => {
      const live = runtimeOutput(o.output);
      return o.enabled && (o.source === lane || o.source === 'sum') && live && live.enabled !== false && !live.mute;
    });
  }
  // Audio RMS is usually far below full scale. A square-root meter with a
  // -72 dBFS floor keeps quiet drivers readable while still reaching full
  // scale only at 0 dBFS. Peak shares the same scale.
  function meterPct(value) {
    if (value === null || !Number.isFinite(value) || value <= -90) return 0;
    const level = Math.min(1, Math.max(0, (Math.min(0, value) + 72) / 72));
    return Math.round(Math.sqrt(level) * 1000) / 10;
  }
  function runtimeSeconds(snapshot) {
    const ms = snapshot && snapshot.test && Number.isFinite(snapshot.test.remaining_ms) ? Math.max(0, snapshot.test.remaining_ms) : 0;
    return fmtNum(ms / 1000, 1);
  }
  function audioBusy() { return Boolean(A.busy || A.applying || A.restartingAudio); }
  function outputQualityText(output) {
    if (!output) return '';
    const parts = [];
    if (Number(output.rate) > 0) parts.push(`${fmtNum(Number(output.rate) / 1000, 2)} ${T('unitKhz')}`);
    if (output.format) {
      const depths = { S16_LE: 16, S24_LE: 24, S24_3_LE: 24, S32_LE: 32, FLOAT32_LE: 32, FLOAT64_LE: 64 };
      const bits = depths[String(output.format).toUpperCase()];
      parts.push(bits ? `${fmtNum(bits, 0)} ${T('bitUnit')}` : String(output.format));
    }
    if (Number(output.channels) > 0) parts.push(`${fmtNum(Number(output.channels), 0)} ${T('channelUnit')}`);
    return parts.length ? `${T('outputBadge')} · ${parts.join(' · ')}` : '';
  }
  function updateAudioControls() {
    const play = $('btn-playback'); const restart = $('btn-restart-audio'); const quality = $('output-quality');
    if (!play || !restart || !quality) return;
    const audio = $('footer-audio'); if (audio) audio.setAttribute('aria-label', T('footerAudioAria'));
    const playback = A.playback; const playing = Boolean(playback && playback.playing);
    play.disabled = audioBusy() || A.playbackBusy || !playback;
    $('playback-icon').textContent = playing ? '❚❚' : '▶';
    const playLabel = T(playback ? (playing ? 'playbackPause' : 'playbackPlay') : 'playbackUnavailable');
    play.title = playLabel; play.setAttribute('aria-label', playLabel);
    let phase = A.playbackUpdatedAt === 0 && A.csrf ? 'playbackLoading' : 'playbackUnavailable';
    if (A.restartingAudio) phase = 'restartingAudio';
    else if (playback) phase = playing ? 'playbackPlaying' : (playback.status === 'pause' ? 'playbackPaused' : 'playbackStopped');
    $('playback-state').textContent = T(phase);
    const now = playback && playback.title
      ? (playback.artist ? `${playback.artist} — ${playback.title}` : playback.title)
      : (playback ? T('playbackNoTrack') : '—');
    $('playback-now').textContent = now; $('playback-now').title = now;
    const restarting = A.restartingAudio;
    restart.disabled = audioBusy() || Boolean(A.runtimeBusy);
    restart.classList.toggle('restarting', restarting);
    restart.setAttribute('aria-busy', restarting ? 'true' : 'false');
    const restartLabel = T(restarting ? 'restartingAudio' : 'restartAudio');
    restart.title = restartLabel; restart.setAttribute('aria-label', restartLabel);
    $('restart-audio-label').textContent = restartLabel;
    const connected = Boolean(A.runtime && A.runtime.connected);
    let qualityText;
    if (A.restartingAudio) qualityText = T('restartingAudio');
    else if (!connected) qualityText = T('outputUnavailable');
    else qualityText = outputQualityText(A.runtime.output) || T('outputUnknown');
    quality.textContent = qualityText;
    quality.title = T('outputTitle');
    quality.classList.toggle('offline', !connected || A.restartingAudio);
  }
  async function refreshPlayback(force) {
    if (!A.csrf || document.hidden || A.playbackInFlight || A.restartingAudio) { updateAudioControls(); return; }
    if (!force && Date.now() - A.playbackUpdatedAt < 2000) return;
    const csrf = A.csrf;
    A.playbackInFlight = true;
    try {
      const res = await api('/api/playback', undefined, { quietAuth: true });
      if (csrf === A.csrf) A.playback = res && res.playback ? res.playback : null;
    } catch (err) {
      if (csrf === A.csrf) A.playback = null;
    } finally {
      A.playbackInFlight = false;
      if (csrf === A.csrf) { A.playbackUpdatedAt = Date.now(); updateAudioControls(); }
    }
  }
  async function togglePlayback() {
    if (audioBusy() || A.playbackBusy || !A.playback) return;
    A.playbackBusy = true; updateAudioControls();
    try {
      const res = await api('/api/playback/toggle', {});
      A.playback = res.playback;
      A.playbackUpdatedAt = Date.now();
    } catch (err) {
      if (!err.authExpired) toastError(err);
    } finally {
      A.playbackBusy = false; A.playbackUpdatedAt = Date.now(); updateAudioControls();
    }
  }
  async function restartAudio() {
    if (audioBusy() || A.runtimeBusy) return;
    A.restartingAudio = true;
    clearTimeout(A.runtimeTimer); A.runtimeTimer = null;
    const generation = (A.runtimeGeneration || 0) + 1; A.runtimeGeneration = generation;
    updateRuntimeUI(); updateAudioControls();
    let ready = false;
    try {
      const restartResult = await api('/api/audio/restart', {});
      const deadline = Date.now() + 5000;
      while (A.csrf && generation === (A.runtimeGeneration || 0) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 300));
        if (!A.csrf || generation !== (A.runtimeGeneration || 0)) break;
        try {
          const res = await api('/api/runtime', undefined, { quietAuth: true });
          if (res && res.runtime && res.runtime.connected) {
            A.runtime = res.runtime; A.runtimeFailed = false; ready = true; break;
          }
        } catch (_) { /* CamillaDSP is still coming back up. */ }
      }
      if (!A.csrf || generation !== (A.runtimeGeneration || 0)) return;
      if (ready && restartResult && restartResult.playback_paused && !restartResult.playback_resumed) toast(T('audioRestartPlaybackPaused'), 'warn', 8000);
      else if (ready) toast(T('audioRestartDone'), 'success');
      else toast(T('audioRestartReconnect'), 'warn', 5000);
      refreshPlayback(true);
    } catch (err) {
      if (!err.authExpired) toast(T('audioRestartFailed', { message: errorText(err) }), 'error', 6500);
    } finally {
      A.restartingAudio = false;
      updateAudioControls(); updateRuntimeUI();
      if (A.csrf) { clearTimeout(A.runtimeTimer); A.runtimeTimer = setTimeout(pollRuntime, 120); }
    }
  }
  async function pollRuntime() {
    clearTimeout(A.runtimeTimer); A.runtimeTimer = null;
    if (A.restartingAudio) {
      if (A.csrf && !document.hidden) A.runtimeTimer = setTimeout(pollRuntime, 300);
      return;
    }
    if (A.csrf && !document.hidden && !A.runtimeInFlight) {
      const generation = A.runtimeGeneration || 0;
      A.runtimeInFlight = true;
      try {
        const res = await api('/api/runtime');
        if (generation === (A.runtimeGeneration || 0) && !A.runtimeBusy && res && res.runtime) { A.runtime = res.runtime; A.runtimeFailed = false; }
      } catch (err) {
        if (generation === (A.runtimeGeneration || 0) && !A.runtimeBusy) {
          A.runtimeFailed = true;
          A.runtime = { connected: false, state: 'Unavailable', error: { code: err.code || 'CAMILLA_UNAVAILABLE', message: errorText(err) }, outputs: [], test: null, updated_at: Date.now() };
        }
      } finally { A.runtimeInFlight = false; updateRuntimeUI(); }
    }
    if (A.csrf && !A.restartingAudio) {
      const since = Date.now() - A.playbackUpdatedAt;
      if (since >= 2000) refreshPlayback(false);
      else if (A.playbackTimer) { clearTimeout(A.playbackTimer); A.playbackTimer = null; }
      if (!A.playbackTimer) A.playbackTimer = setTimeout(() => { A.playbackTimer = null; refreshPlayback(false); }, Math.max(100, 2000 - since));
    }
    if (A.csrf && !document.hidden) A.runtimeTimer = setTimeout(pollRuntime, A.runtime && A.runtime.connected ? 250 : 1200);
  }
  async function runtimeCommand(path, payload, kind, target) {
    if (A.runtimeBusy || audioBusy()) return;
    A.runtimeGeneration = (A.runtimeGeneration || 0) + 1;
    A.runtimeBusy = { kind, target };
    updateRuntimeUI();
    try {
      const res = await api(path, payload);
      if (res && res.runtime) { A.runtime = res.runtime; A.runtimeFailed = false; }
    } catch (err) {
      toastError(err);
    } finally {
      A.runtimeGeneration = (A.runtimeGeneration || 0) + 1; A.runtimeBusy = null;
      updateRuntimeUI();
      clearTimeout(A.runtimeTimer); A.runtimeTimer = setTimeout(pollRuntime, 180);
    }
  }
  function toggleRuntimeInputMute(lane) {
    if (A.runtimeBusy || audioBusy()) return;
    if (!runtimeReady()) { toast(T('runtimeOffline'), 'warn'); return; }
    const live = runtimeInput(lane);
    if (!live) { toast(T('liveNoChannel'), 'warn'); return; }
    if (A.runtime.test) { toast(T('err.TEST_ACTIVE'), 'warn'); return; }
    runtimeCommand('/api/runtime/mute', { input: lane, mute: !live.muted }, 'input-mute', lane);
  }
  function toggleRuntimeOutputMute(n) {
    if (A.runtimeBusy || audioBusy()) return;
    if (!runtimeReady()) { toast(T('runtimeOffline'), 'warn'); return; }
    const live = runtimeOutput(n);
    if (!live) { toast(T('liveNoChannel'), 'warn'); return; }
    if (A.runtime.test) { toast(T('err.TEST_ACTIVE'), 'warn'); return; }
    runtimeCommand('/api/runtime/mute', { output: n, mute: !live.mute }, 'output-mute', n);
  }
  function toggleRuntimeOutputTest(n) {
    if (A.runtimeBusy || audioBusy()) return;
    if (!runtimeReady()) { toast(T('runtimeOffline'), 'warn'); return; }
    if (outputTestActive(n)) { runtimeCommand('/api/runtime/test', { cancel: true }, 'test', `output:${n}`); return; }
    if (A.runtime.test) { toast(T('testDisabledOther'), 'warn'); return; }
    if (!outputCanTest(n)) { toast(T('liveOutputDisabled'), 'warn'); return; }
    runtimeCommand('/api/runtime/test', { kind: 'output', output: n }, 'test', `output:${n}`);
  }
  function toggleRuntimeInputTest(lane) {
    if (A.runtimeBusy || audioBusy()) return;
    if (!runtimeReady()) { toast(T('runtimeOffline'), 'warn'); return; }
    if (inputTestActive(lane)) { runtimeCommand('/api/runtime/test', { cancel: true }, 'test', `input:${lane}`); return; }
    if (A.runtime.test) { toast(T('testDisabledOther'), 'warn'); return; }
    if (!runtimeInput(lane)) { toast(T('liveNoChannel'), 'warn'); return; }
    if (!inputCanTest(lane)) { toast(T('testNoOutputs'), 'warn'); return; }
    runtimeCommand('/api/runtime/test', { kind: 'input', input: lane }, 'test', `input:${lane}`);
  }
  function runtimeBypassNodes(n) {
    const nodes = A.runtime && Array.isArray(A.runtime.bypass_nodes) ? A.runtime.bypass_nodes : [];
    return nodes.filter((node) => Number(node.output) === Number(n));
  }
  function bypassRuntimeBlocked() {
    return Boolean(A.runtimeBusy || audioBusy() || !runtimeReady() || runtimeTest());
  }
  function bypassNodeLabel(node) {
    if (node.section === 'eq') {
      const kinds = { peaking: 'bypassKindPeaking', lowshelf: 'bypassKindLowshelf', highshelf: 'bypassKindHighshelf' };
      return T(kinds[node.kind] || 'bypassBand', { n: Number(node.index) + 1 });
    }
    if (node.section === 'range') return T(node.kind === 'highpass' ? 'bypassHighpass' : node.kind === 'lowpass' ? 'bypassLowpass' : 'sectionRange');
    const info = sectionInfo(node.section);
    return info ? info.label : node.name;
  }
  function bypassSelection(n) {
    return A.bypassPending && Number(A.bypassOutput) === Number(n) ? A.bypassPending : null;
  }
  function bypassChanges(n) {
    const pending = bypassSelection(n);
    if (!pending) return [];
    return runtimeBypassNodes(n).filter((node) => pending.has(node.name) !== Boolean(node.bypassed))
      .map((node) => ({ name: node.name, bypass: pending.has(node.name), node }));
  }
  function bypassNeedsConfirmation(changes) {
    return changes.some((change) => change.bypass === true && change.node && change.node.section === 'range');
  }
  async function applyRuntimeBypassChanges(changes, n, acknowledged) {
    if (!changes.length || bypassRuntimeBlocked()) return false;
    let applied = true;
    A.runtimeGeneration = (A.runtimeGeneration || 0) + 1;
    A.runtimeBusy = { kind: 'bypass', target: `output:${n}` };
    updateRuntimeUI();
    try {
      for (const change of changes) {
        const payload = { name: change.name, bypass: Boolean(change.bypass) };
        if (acknowledged === true && change.bypass === true && change.node.section === 'range') payload.crossover_acknowledged = true;
        const res = await api('/api/runtime/bypass', payload);
        if (res && res.runtime) { A.runtime = res.runtime; A.runtimeFailed = false; }
        else { applied = false; break; }
      }
    } catch (err) {
      applied = false;
      toastError(err);
    } finally {
      A.runtimeGeneration = (A.runtimeGeneration || 0) + 1; A.runtimeBusy = null;
      updateRuntimeUI();
      clearTimeout(A.runtimeTimer); A.runtimeTimer = setTimeout(pollRuntime, 180);
    }
    return applied;
  }
  function stageRuntimeBypass(name, bypass, n) {
    const pending = bypassSelection(n);
    const nodes = runtimeBypassNodes(n);
    if (bypassRuntimeBlocked() || !pending || !nodes.some((node) => node.name === name)) {
      refreshBypassUI(); return;
    }
    if (bypass) pending.add(name); else pending.delete(name);
    refreshBypassUI();
  }
  async function commitRuntimeBypass(n) {
    if (A.runtimeBusy || audioBusy()) return;
    if (!runtimeReady()) { toast(T('bypassUnavailable'), 'warn'); refreshBypassUI(); return; }
    if (runtimeTest()) { toast(T('err.TEST_ACTIVE'), 'warn'); refreshBypassUI(); return; }
    const changes = bypassChanges(n);
    if (!changes.length) return;
    if (bypassNeedsConfirmation(changes)) { openBypassConfirmation(n, changes); return; }
    const applied = await applyRuntimeBypassChanges(changes, n, false);
    if (applied) {
      closeBypassDialog();
      toast(T('bypassAppliedToast', { count: changes.length }), 'bypass');
    }
  }
  function refreshBypassRows(container) {
    const n = Number(container.getAttribute('data-bypass-rows'));
    const nodes = runtimeBypassNodes(n);
    const pending = bypassSelection(n);
    const signature = nodes.map((node) => node.name).join('|');
    if (container.getAttribute('data-bypass-signature') !== signature) {
      clear(container); container.setAttribute('data-bypass-signature', signature);
      if (!nodes.length) container.appendChild(h('p', { class: 'hint live-bypass-empty', text: T('bypassNoNodes') }));
      nodes.forEach((node, index) => {
        const id = `bypass-switch-${n}-${index}`;
        container.appendChild(h('label', { class: 'live-bypass-row', for: id },
          h('input', { type: 'checkbox', id, 'data-live-bypass': node.name, 'data-output': n, onchange: (event) => stageRuntimeBypass(node.name, event.target.checked, n) }),
          h('span', { class: 'switch-track', 'aria-hidden': 'true' }),
          h('span', { class: 'live-bypass-name', text: bypassNodeLabel(node) }),
          h('span', { class: 'live-bypass-state', text: '' })));
      });
    }
    const blocked = bypassRuntimeBlocked();
    for (const row of container.querySelectorAll('.live-bypass-row')) {
      const name = row.querySelector('[data-live-bypass]').getAttribute('data-live-bypass');
      const node = nodes.find((item) => item.name === name); if (!node) continue;
      const checkbox = row.querySelector('[data-live-bypass]');
      const wanted = pending ? pending.has(name) : Boolean(node.bypassed);
      const staged = Boolean(pending) && wanted !== Boolean(node.bypassed);
      checkbox.checked = wanted; checkbox.disabled = blocked;
      row.classList.toggle('is-disabled', blocked);
      row.classList.toggle('is-on', wanted);
      row.classList.toggle('is-staged', staged);
      const state = row.querySelector('.live-bypass-state');
      if (state) state.textContent = T(staged ? (wanted ? 'bypassWillOn' : 'bypassWillOff') : (wanted ? 'bypassOn' : 'bypassOff'));
      row.title = !runtimeReady() ? T('bypassUnavailable') : runtimeTest() ? T('err.TEST_ACTIVE') : '';
    }
    const empty = container.querySelector('.live-bypass-empty'); if (empty) empty.textContent = T(!runtimeReady() ? 'bypassUnavailable' : 'bypassNoNodes');
  }
  function closeBypassDialog() {
    const dialog = $('bypass-dialog');
    if (dialog && dialog.open) dialog.close();
  }
  function closeBypassConfirmation() {
    const dialog = $('bypass-confirm-dialog');
    if (dialog && dialog.open) dialog.close();
  }
  function openBypassConfirmation(n, changes) {
    const dialog = $('bypass-confirm-dialog');
    const risky = changes.filter((change) => change.bypass === true && change.node.section === 'range');
    if (!dialog || !risky.length) return;
    dialog.setAttribute('data-output', String(n));
    $('bypass-confirm-list-label').textContent = T('bypassConfirmListLabel', { count: risky.length });
    const list = $('bypass-confirm-list'); clear(list);
    for (const change of risky) list.appendChild(h('li', { text: `OUT ${String(n).padStart(2, '0')} · ${bypassNodeLabel(change.node)}` }));
    $('bypass-confirm-ack').checked = false;
    refreshBypassConfirmationUI();
    if (!dialog.open) dialog.showModal();
  }
  function refreshBypassConfirmationUI() {
    const dialog = $('bypass-confirm-dialog'); const ack = $('bypass-confirm-ack'); const submit = $('bypass-confirm-submit');
    if (!dialog || !ack || !submit) return;
    const busy = Boolean(A.runtimeBusy || audioBusy());
    ack.disabled = busy || bypassRuntimeBlocked();
    submit.disabled = busy || bypassRuntimeBlocked() || !ack.checked;
    const cancel = $('bypass-confirm-cancel'); if (cancel) cancel.disabled = busy;
  }
  async function confirmRuntimeBypass(n) {
    const dialog = $('bypass-confirm-dialog'); const ack = $('bypass-confirm-ack');
    if (!dialog || !ack || !ack.checked || bypassRuntimeBlocked() || !bypassSelection(n)) return;
    const changes = bypassChanges(n);
    if (!changes.length || !bypassNeedsConfirmation(changes)) {
      closeBypassConfirmation(); refreshBypassUI(); return;
    }
    // The acknowledgement is tied to this red confirmation only. Merely
    // staging a checkbox in the main bypass dialog never sets it.
    closeBypassConfirmation();
    const applied = await applyRuntimeBypassChanges(changes, n, true);
    if (applied) {
      closeBypassDialog();
      toast(T('bypassAppliedToast', { count: changes.length }), 'bypass');
    }
  }
  function openBypassDialog() {
    const o = outputOf(A.selected); const dialog = $('bypass-dialog');
    if (!o || !dialog || dialog.open) return;
    A.bypassOutput = o.output;
    A.bypassPending = new Set(runtimeBypassNodes(o.output).filter((node) => node.bypassed).map((node) => node.name));
    dialog.setAttribute('data-output', String(o.output));
    $('bypass-dialog-eyebrow').textContent = `OUT ${String(o.output).padStart(2, '0')} · ${outputName(o)}`;
    dialog.querySelector('[data-bypass-summary]').setAttribute('data-bypass-summary', String(o.output));
    const rows = $('bypass-dialog-rows');
    rows.setAttribute('data-bypass-rows', String(o.output));
    rows.removeAttribute('data-bypass-signature'); clear(rows);
    refreshBypassUI();
    dialog.showModal();
    const close = dialog.querySelector('[data-close-dialog="bypass-dialog"]');
    if (close) close.setAttribute('aria-label', T('close'));
  }
  function sectionBypassWarning(section, n) {
    const nodes = runtimeBypassNodes(n).filter((node) => node.section === section);
    const count = nodes.filter((node) => node.bypassed).length;
    if (!count) return null;
    return h('p', { class: 'bypass-warning', 'data-section-bypass-warning': section, role: 'status' },
      h('span', { class: 'bypass-warning-mark', 'aria-hidden': 'true', text: '!' }),
      h('span', { text: T('bypassSectionWarning', { count, total: nodes.length }) }));
  }
  function refreshBypassUI() {
    const inspector = $('inspector'); if (!inspector || !A.draft) return;
    for (const container of document.querySelectorAll('[data-bypass-rows]')) refreshBypassRows(container);
    const blocked = bypassRuntimeBlocked();
    for (const summary of document.querySelectorAll('[data-bypass-summary]')) {
      const n = Number(summary.getAttribute('data-bypass-summary')); const nodes = runtimeBypassNodes(n);
      const count = nodes.filter((node) => node.bypassed).length;
      summary.textContent = !runtimeReady() ? T('bypassUnavailable') : count ? T('bypassCount', { count, total: nodes.length }) : T('bypassAllActive');
      summary.classList.toggle('is-on', count > 0);
    }
    const dialog = $('bypass-dialog');
    const busy = Boolean(A.runtimeBusy || audioBusy());
    const apply = $('bypass-dialog-apply');
    if (apply) {
      const changes = dialog ? bypassChanges(Number(dialog.getAttribute('data-output'))) : [];
      apply.disabled = blocked || !changes.length;
      apply.setAttribute('aria-busy', String(Boolean(A.runtimeBusy && A.runtimeBusy.kind === 'bypass')));
    }
    const cancel = $('bypass-dialog-cancel');
    if (cancel) cancel.disabled = busy;
    if (dialog) for (const close of dialog.querySelectorAll('[data-close-dialog="bypass-dialog"]')) close.disabled = busy;
    const notice = $('bypass-dialog-change');
    if (notice) {
      const changes = dialog && dialog.open ? bypassChanges(Number(dialog.getAttribute('data-output'))) : [];
      notice.hidden = !changes.length;
      notice.textContent = changes.length ? T('bypassStagedNotice', { count: changes.length }) : '';
    }
    const dangerNotice = $('bypass-danger-notice');
    if (dangerNotice) dangerNotice.hidden = !(dialog && dialog.open && bypassNeedsConfirmation(bypassChanges(Number(dialog.getAttribute('data-output')))));
    refreshBypassConfirmationUI();
    for (const button of inspector.querySelectorAll('[data-bypass-open]')) {
      const n = Number(button.getAttribute('data-bypass-open')); const nodes = runtimeBypassNodes(n);
      const count = nodes.filter((node) => node.bypassed).length;
      button.classList.toggle('is-bypassed', count > 0);
      button.disabled = Boolean(A.runtimeBusy || audioBusy());
      button.setAttribute('aria-label', T(count ? 'bypassButtonActive' : 'bypassButtonIdle', { count, total: nodes.length }));
      button.title = !runtimeReady() ? T('bypassUnavailable') : T(count ? 'bypassButtonActive' : 'bypassButtonIdle', { count, total: nodes.length });
      const badge = button.querySelector('[data-bypass-button-count]');
      if (badge) { badge.hidden = !count; badge.textContent = count ? String(count) : ''; badge.title = T('bypassButtonCount', { count }); }
    }
    for (const chip of document.querySelectorAll('[data-bypass-chip]')) {
      const n = Number(chip.getAttribute('data-bypass-chip')); const nodes = runtimeBypassNodes(n);
      const count = nodes.filter((node) => node.bypassed).length;
      chip.hidden = !count; chip.textContent = count ? T('bypassChip', { count }) : '';
    }
    refreshSectionCards();
  }
  function updateRuntimeUI() {
    const status = $('runtime-status');
    if (status) {
      const test = A.runtime && A.runtime.test;
      const busyTest = A.runtimeBusy && A.runtimeBusy.kind === 'test';
      let text = T('liveConnecting'); let kind = 'connecting';
      if (A.runtime && A.runtime.connected) {
        if (busyTest) { text = T('testStarting'); kind = 'test'; }
        else if (test) { text = T('liveTest', { s: runtimeSeconds(A.runtime) }); kind = 'test'; }
        else { text = T('liveReady'); kind = 'ready'; }
      } else if (A.runtime) { text = T('liveUnavailable'); kind = 'error'; }
      status.textContent = text; status.title = (A.runtime && A.runtime.error && A.runtime.error.message) ? `${T('liveHint')} ${A.runtime.error.message}` : T('liveHint');
      status.className = `runtime-status is-${kind}`;
    }
    const ready = runtimeReady(); const test = A.runtime && A.runtime.test;
    const blocked = Boolean(A.runtimeBusy || audioBusy());
    for (const node of $('signal-map').querySelectorAll('.signal-node')) {
      const n = Number(node.getAttribute('data-output')); const live = runtimeOutput(n);
      const draft = outputOf(n); const draftEnabled = Boolean(draft && draft.enabled);
      const liveEnabled = Boolean(live && live.enabled !== false);
      const meterVisible = draftEnabled && liveEnabled;
      const muted = Boolean(live && live.mute) || outputSourceMuted(draft);
      const activeTest = Boolean(test && Array.isArray(test.outputs) && test.outputs.map(Number).includes(n));
      const rms = live && Number.isFinite(Number(live.rms)) ? Number(live.rms) : null;
      const peak = live && Number.isFinite(Number(live.peak)) ? Number(live.peak) : null;
      const silent = !ready || !live || !meterVisible || muted || rms === null || rms <= -90;
      const pct = (value) => silent || value === null ? 0 : meterPct(value);
      node.style.setProperty('--live-rms', `${pct(rms).toFixed(1)}%`); node.style.setProperty('--live-peak', `${pct(peak).toFixed(1)}%`);
      node.classList.toggle('live-muted', muted); node.classList.toggle('live-testing', activeTest); node.classList.toggle('live-unlinked', ready && !live);
      node.classList.toggle('live-disabled', !draftEnabled); node.classList.toggle('live-inactive', draftEnabled && Boolean(live && !liveEnabled));
      const meter = node.querySelector('.signal-level'); const value = node.querySelector('.signal-level-value');
      if (meter) {
        meter.classList.toggle('silent', silent); meter.classList.toggle('muted', muted);
        meter.setAttribute('aria-valuenow', String(silent ? -72 : Math.max(-72, Math.min(0, Math.round(rms)))));
        const valueText = muted ? T('muteAction') : !meterVisible ? T('copyDisabled') : !ready ? T('liveUnavailable') : (rms === null || rms <= -90) ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`;
        meter.setAttribute('aria-valuetext', activeTest ? `${T('testShort')} ${runtimeSeconds(A.runtime)}` : valueText);
        if (value) value.textContent = activeTest ? T('testMeter', { s: runtimeSeconds(A.runtime) }) : muted ? T('muteAction') : !meterVisible || !ready ? '—' : (rms === null || rms <= -90) ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`;
      }
      const actions = node.parentElement;
      const muteButton = actions && actions.querySelector('.signal-live-btn.signal-mute');
      if (muteButton) {
        const ownMuted = Boolean(live && live.mute);
        muteButton.classList.toggle('on', ownMuted);
        muteButton.setAttribute('aria-pressed', ownMuted ? 'true' : 'false');
        muteButton.disabled = blocked || !ready || !live || Boolean(test);
        const muteTitle = ownMuted ? T('unmuteOutputLabel', { n }) : T('muteOutputLabel', { n });
        const title = !ready ? T('runtimeOffline') : !live ? T('liveNoChannel') : test ? T('err.TEST_ACTIVE') : muteTitle;
        muteButton.title = title; muteButton.setAttribute('aria-label', title);
      }
      const testButton = actions && actions.querySelector('.signal-live-btn.signal-test');
      if (testButton) {
        const active = outputTestActive(n); const busyHere = testBusyAt(`output:${n}`);
        testButton.setAttribute('aria-pressed', active ? 'true' : 'false');
        testButton.disabled = blocked || !ready || (!active && (Boolean(test) || !outputCanTest(n)));
        testButton.classList.toggle('running', active || busyHere);
        const title = busyHere ? T('testStarting') : active ? T('testCancel') : !ready ? T('runtimeOffline') : !draftEnabled || !liveEnabled ? T('liveOutputDisabled') : test ? T('testDisabledOther') : !live ? T('liveNoChannel') : T('testStartOutput', { n });
        testButton.title = title; testButton.setAttribute('aria-label', title);
        const label = testButton.querySelector('.live-btn-label'); if (label) label.textContent = busyHere ? '…' : active ? T('testStop') : T('testAction');
      }
    }
    // Capture meters and negotiated format are part of the same live sample.
    const capture = A.runtime && A.runtime.connected ? A.runtime.capture : null;
    const testingNow = Boolean(test) || Boolean(A.runtimeBusy && A.runtimeBusy.kind === 'test');
    for (const [lane, index] of [['L', 0], ['R', 1]]) {
      const meter = document.querySelector(`.input-level[data-capture="${lane}"]`);
      if (!meter) continue;
      const input = runtimeInput(lane); const muted = Boolean(input && input.muted);
      const muteButton = document.querySelector(`.signal-live-btn[data-input-mute="${lane}"]`);
      if (muteButton) {
        muteButton.setAttribute('aria-pressed', muted ? 'true' : 'false');
        muteButton.disabled = blocked || !ready || !input || Boolean(test);
        const muteTitle = muted ? T('unmuteLabel', { lane }) : T('muteLabel', { lane });
        const title = !ready ? T('runtimeOffline') : !input ? T('liveNoChannel') : test ? T('err.TEST_ACTIVE') : muteTitle;
        muteButton.title = title; muteButton.setAttribute('aria-label', title);
      }
      const inputTestButton = document.querySelector(`.signal-live-btn[data-input-test="${lane}"]`);
      if (inputTestButton) {
        const active = inputTestActive(lane); const busyHere = testBusyAt(`input:${lane}`); const canTest = inputCanTest(lane);
        inputTestButton.setAttribute('aria-pressed', active ? 'true' : 'false');
        inputTestButton.disabled = blocked || !ready || (!active && (Boolean(test) || !input || !canTest));
        inputTestButton.classList.toggle('running', active || busyHere);
        const title = busyHere ? T('testStarting') : active ? T('testCancel') : !ready ? T('runtimeOffline') : !input ? T('liveNoChannel') : test ? T('testDisabledOther') : !canTest ? T('testNoOutputs') : T('testStartInput', { lane });
        inputTestButton.title = title; inputTestButton.setAttribute('aria-label', title);
        const label = inputTestButton.querySelector('.live-btn-label'); if (label) label.textContent = busyHere ? '…' : active ? T('testStop') : T('testAction');
      }
      const rms = capture && Array.isArray(capture.rms) && Number.isFinite(capture.rms[index]) ? capture.rms[index] : null;
      const peak = capture && Array.isArray(capture.peak) && Number.isFinite(capture.peak[index]) ? capture.peak[index] : null;
      const activeInputTest = inputTestActive(lane);
      const silent = !ready || testingNow || muted || rms === null || rms <= -90;
      const pct = (value) => silent || value === null ? 0 : meterPct(value);
      meter.style.setProperty('--live-rms', `${pct(rms).toFixed(1)}%`); meter.style.setProperty('--live-peak', `${pct(peak).toFixed(1)}%`);
      meter.classList.toggle('silent', silent); meter.classList.toggle('muted', muted && !testingNow);
      meter.setAttribute('aria-valuenow', String(silent ? -72 : Math.max(-72, Math.min(0, Math.round(rms)))));
      const valueText = !ready ? T('liveUnavailable') : activeInputTest ? `${T('testShort')} ${runtimeSeconds(A.runtime)}` : testingNow ? T('inputTestSource') : muted ? T('muteAction') : rms === null || rms <= -90 ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`;
      const textValue = !ready ? '—' : activeInputTest ? T('testMeter', { s: runtimeSeconds(A.runtime) }) : testingNow ? '—' : muted ? T('muteAction') : rms === null || rms <= -90 ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`;
      meter.setAttribute('aria-valuetext', valueText);
      const valueNode = meter.querySelector('.signal-level-value'); if (valueNode) valueNode.textContent = textValue;
    }
    for (const lane of ['L', 'R']) {
      const formatNode = document.getElementById(`input-format-${lane}`);
      if (!formatNode) continue;
      if (!ready || !capture) { formatNode.textContent = '—'; formatNode.removeAttribute('title'); continue; }
      if (testingNow) { formatNode.textContent = T('inputTestSource'); formatNode.title = capture.test ? 'SignalGenerator · WhiteNoise' : ''; continue; }
      const rate = Number(capture.measured_rate) > 0 ? Number(capture.measured_rate) : Number(capture.rate) > 0 ? Number(capture.rate) : null;
      let rateLabel = '';
      if (rate) {
        rateLabel = rate >= 1000 ? T('inputRateKhz', { rate: fmtNum(rate / 1000, rate % 1000 ? 1 : 0) }) : T('inputRateHz', { rate });
      }
      const rawFormat = String(capture.format || '').trim();
      const match = /^(?:S|U|F|FLOAT)(\d+)/i.exec(rawFormat);
      const bits = match ? Number(match[1]) : null;
      const isFloat = /^(?:F|FLOAT)/i.test(rawFormat);
      let formatLabel = rawFormat;
      if (rateLabel && bits) formatLabel = T(isFloat ? 'inputFormatFloat' : 'inputFormat', { rate: rateLabel, bits });
      else if (bits) formatLabel = T('inputBits', { bits });
      else if (rateLabel) formatLabel = rateLabel;
      formatNode.textContent = formatLabel || T('inputUnknown');
      formatNode.title = [rawFormat, rate ? `${rate} Hz` : ''].filter(Boolean).join(' · ');
    }
    refreshBypassUI();
    updateInspectorRuntime();
  }

  // -------------------------------- language ---------------------------------
  function applyStaticLanguage() {
    document.documentElement.lang = A.lang;
    document.title = T('pageTitle');
    for (const node of document.querySelectorAll('[data-i18n]')) node.textContent = T(node.getAttribute('data-i18n'), { count: CHANNEL_COUNT });
    const orbitCount = $('welcome-output-count'); if (orbitCount) orbitCount.textContent = String(CHANNEL_COUNT);
    for (const button of document.querySelectorAll('[data-set-lang]')) {
      const active = button.getAttribute('data-set-lang') === A.lang;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    $('scheme-name').setAttribute('aria-label', T('schemeNameAria'));
    $('pair-code').setAttribute('aria-label', T('pairCodeLabel'));
    updateAudioControls();
  }
  function setLanguage(next, persist) {
    if (next !== 'ru' && next !== 'en') return;
    if (next === A.lang && persist) { return; }
    const previous = A.lang;
    A.lang = next;
    applyStaticLanguage();
    if (A.view) { renderCanvas(); renderInspector(); updateFooter(); }
    renderTopbar();
    if ($('schemes-dialog').open) renderSchemes();
    if ($('history-dialog').open) renderHistory();
    if ($('preview-dialog').open) renderPreview();
    if (persist && A.csrf) {
      api('/api/language', { language: next }).then((res) => { if (A.state) A.state.language = res.language; }).catch((err) => {
        if (err.authExpired) return;
        A.lang = previous; applyStaticLanguage(); renderCanvas(); renderInspector(); updateFooter(); renderTopbar(); toastError(err);
      });
    }
  }

  // ------------------------------ pair / shell ------------------------------
  function showPair(message) {
    clearTimeout(A.runtimeTimer); A.runtimeTimer = null; clearTimeout(A.playbackTimer); A.playbackTimer = null;
    A.runtimeGeneration = (A.runtimeGeneration || 0) + 1;
    A.runtime = null; A.runtimeBusy = null;
    A.playback = null; A.playbackBusy = false; A.playbackInFlight = false; A.playbackUpdatedAt = 0;
    A.restartingAudio = false; A.runtimeInFlight = false;
    document.querySelectorAll('dialog[open]').forEach((dialog) => { try { dialog.close(); } catch (_) {} });
    $('screen-app').hidden = true; $('footer').hidden = true; $('screen-pair').hidden = false;
    $('busy-overlay').hidden = true; A.busy = false; A.applying = false;
    const error = $('pair-error');
    if (message) { error.textContent = message; error.hidden = false; } else { error.textContent = ''; error.hidden = true; }
    applyStaticLanguage();
    setTimeout(() => { try { $('pair-code').focus(); } catch (_) {} }, 30);
  }
  function expireToPair(language) {
    A.csrf = ''; A.view = null; A.draft = null; A.saved = ''; A.state = null; A.plan = null;
    if (language === 'ru' || language === 'en') A.lang = language;
    showPair(T('sessionExpired'));
  }
  async function submitPair(event) {
    event.preventDefault();
    const input = $('pair-code'); const error = $('pair-error');
    const digits = input.value.replace(/\D/g, '');
    if (digits.length !== 4) { error.textContent = T('invalidCodeLength'); error.hidden = false; input.focus(); return; }
    error.hidden = true; $('pair-submit').disabled = true;
    const previousLanguage = A.lang;
    try {
      const res = await api('/api/pair', { code: digits });
      A.csrf = res.csrf_token; A.lang = res.language || previousLanguage;
      input.value = ''; await loadState();
    } catch (err) {
      error.textContent = errorText(err); error.hidden = false; input.select();
    } finally { $('pair-submit').disabled = false; }
  }
  function openOutputQuality() {
    const quality = (A.state && A.state.output_quality) || {};
    $('q-rate').value = quality.output_rate || 'auto';
    $('q-format').value = quality.output_format || 'auto';
    $('q-resampler').value = quality.resampler_profile || 'Balanced';
    if (!$('quality-dialog').open) $('quality-dialog').showModal();
  }
  async function saveOutputQuality() {
    const button = $('quality-save');
    button.disabled = true;
    try {
      const res = await api('/api/output-quality', {
        output_rate: $('q-rate').value, output_format: $('q-format').value,
        resampler_profile: $('q-resampler').value,
      });
      if (A.state) A.state.output_quality = res.output_quality;
      A.plan = null;
      closeDialog('quality-dialog');
      toast(T('qualitySaved'));
    } catch (err) { toastError(err); }
    finally { button.disabled = false; }
  }
  async function loadState() {
    let res;
    try { res = await api('/api/state', undefined, { quietAuth: !A.csrf }); } catch (err) {
      if (err.authExpired) return;
      if (err.code === 'AUTH_REQUIRED') { showPair(''); return; }
      showPair(errorText(err)); return;
    }
      A.csrf = res.csrf_token; A.state = res.state; A.lang = res.state.language === 'en' ? 'en' : 'ru';
      syncChannelCount(res.state);
      const orbitCount = $('welcome-output-count'); if (orbitCount) orbitCount.textContent = String(CHANNEL_COUNT);
    A.runtime = null; A.playback = null; A.playbackUpdatedAt = 0; updateRuntimeUI(); updateAudioControls(); pollRuntime();
    $('screen-pair').hidden = true; $('screen-app').hidden = false;
    applyStaticLanguage(); renderTopbar();
    if (A.view) { renderCanvas(); renderInspector(); } else { $('welcome').hidden = false; $('editor').hidden = true; }
    updateFooter();
    if ($('schemes-dialog').open) renderSchemes();
    if ($('history-dialog').open) renderHistory();
  }
  async function refreshStateOnly() {
    try {
      const res = await api('/api/state'); A.csrf = res.csrf_token; A.state = res.state; syncChannelCount(res.state); renderTopbar();
      if ($('schemes-dialog').open) renderSchemes();
      if ($('history-dialog').open) renderHistory();
    } catch (err) { toastError(err); }
  }
  function renderTopbar() {
    const now = $('now-playing'); if (!now) return;
    const state = A.state; if (!state) { now.textContent = '—'; return; }
    const cat = state.catalog || {};
    if (!cat.ok) { now.textContent = '—'; now.title = (cat.error && cat.error.message) || ''; return; }
    const active = cat.data.active || {}; let text = '';
    if (active.exists && cat.data.activeName) text = cat.data.activeName;
    else {
      const latest = (state.history && state.history.ok ? state.history.attempts : []).find((a) => a.ok && a.verified_live);
      if (latest && (latest.previous_scheme !== undefined || latest.scheme_name)) text = `${latest.scheme_name || T('historyUnknownScheme')} · ${T('revShort')} ${latest.revision}`;
      else if (active.exists) text = T('currentConfigUnknown');
      else text = T('currentConfigBuiltin');
    }
    now.textContent = text; now.title = text;
  }

  // ------------------------------- view state --------------------------------
  function isDirty() { return Boolean(A.draft && JSON.stringify(A.draft) !== A.saved); }
  function applyView(view, options) {
    const settings = options || {};
    A.view = view; A.draft = clone(view.revision.scheme); A.saved = JSON.stringify(A.draft); A.inputErrors = {};
    if (settings.resetSelection || !outputOf(A.selected)) A.selected = 1;
    const preferred = outputOf(A.selected);
    if (!preferred || !settings.resetSelection && settings.keepSelection === false) A.selected = 1;
    $('scheme-name').value = A.draft.name || '';
    $('scheme-note').value = A.draft.note || '';
    $('scheme-rev').textContent = T('revPill', { n: view.revision.revision });
    $('welcome').hidden = true; $('editor').hidden = false; $('footer').hidden = false;
    renderCanvas(); renderInspector(); updateFooter();
  }
  function clearDeletedView() {
    // The library entry is gone. Do not leave its editable draft pointing at
    // a scheme that a later save/open request can no longer address.
    A.view = null; A.draft = null; A.saved = ''; A.inputErrors = {}; A.plan = null;
    A.selected = 1;
    $('editor').hidden = true; $('welcome').hidden = false;
    updateFooter();
  }
  function renderSchemeSource() {
    const node = $('scheme-source'); const base = A.draft && A.draft.base;
    if (!base) { node.textContent = ''; node.removeAttribute('title'); return; }
    node.textContent = base.kind === 'builtin' ? T('basedOnBuiltin', { name: templateName(base.id) }) : T('basedOnScheme');
    node.title = node.textContent;
  }
  async function confirmDiscard() {
    if (!isDirty()) return true;
    return askConfirm(T('discardTitle'), T('discardBody'), T('discardAction'), T('discardCancel'));
  }
  async function openSchemeById(id) {
    if (A.busy) { toast(T('busyPleaseWait'), 'warn'); return; }
    const scheme = A.state && A.state.schemes && Array.isArray(A.state.schemes.schemes)
      ? A.state.schemes.schemes.find((item) => item.id === id) : null;
    if (scheme) {
      const needed = schemeRequiredChannels(scheme);
      if (needed > CHANNEL_COUNT) { toast(T('schemeNeedsOutputs', { needed, available: CHANNEL_COUNT }), 'warn'); return; }
    }
    if (!(await confirmDiscard())) return;
    if (A.view && A.view.id === id) { closeDialog('schemes-dialog'); return; }
    A.busy = true; showBusy(T('opening'));
    try {
      const res = await api('/api/open', { id });
      applyView(res.view, { resetSelection: true });
      closeDialog('schemes-dialog');
      toast(T('openedToast', { name: A.draft.name || T('unnamed') }), 'success');
      refreshStateOnly();
    } catch (err) { toastError(err); } finally { A.busy = false; hideBusy(); updateFooter(); }
  }
  async function createScheme(baseId) {
    if (A.busy) { toast(T('busyPleaseWait'), 'warn'); return; }
    if (!(await confirmDiscard())) return;
    A.busy = true; showBusy(T('creating'));
    try {
      const res = await api('/api/create', { base_id: baseId });
      applyView(res.view, { resetSelection: true });
      closeDialog('schemes-dialog');
      toast(T('createdToast', { name: A.draft.name || T('unnamed') }), 'success');
      refreshStateOnly();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { toastError(err); } finally { A.busy = false; hideBusy(); updateFooter(); }
  }
  async function deleteScheme(scheme) {
    if (A.busy || A.applying) { toast(T('busyPleaseWait'), 'warn'); return; }
    const name = scheme.name || T('unnamed');
    let message = T('deleteSchemeBody', { name, rev: scheme.current_revision });
    if (schemeIsActive(scheme)) message += ' ' + T('deleteSchemePlaying');
    if (A.view && A.view.id === scheme.id && isDirty()) message += ' ' + T('deleteSchemeDraft');
    if (!(await askConfirm(T('deleteSchemeTitle'), message, T('deleteSchemeConfirm'), T('cancel'), true))) return;
    A.busy = true; updateFooter(); showBusy(T('deletingScheme'));
    let deleted = false;
    try {
      await api('/api/delete', { id: scheme.id, expected_revision: scheme.current_revision, confirmed: true });
      deleted = true;
      if (A.view && A.view.id === scheme.id) clearDeletedView();
      toast(T('deletedSchemeToast', { name }), 'success');
    } catch (err) {
      toastError(err);
    } finally { A.busy = false; hideBusy(); updateFooter(); }
    // Refresh both on success and on conflict so the drawer never offers a
    // stale revision for a second attempt.
    await refreshStateOnly();
    if (deleted && $('schemes-dialog').open) renderSchemes();
  }
  function exportFilename(scheme) {
    const safe = String(scheme.name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').trim().slice(0, 60);
    return `dspstudio-${safe || 'scheme'}-r${Number(scheme.current_revision) || 1}.json`;
  }
  async function exportScheme(scheme) {
    if (A.busy || A.applying) { toast(T('busyPleaseWait'), 'warn'); return; }
    A.busy = true; updateFooter();
    try {
      const res = await api('/api/scheme-export', { id: scheme.id });
      const blob = new Blob([JSON.stringify(res.export, null, 2) + '\n'], { type: 'application/json' });
      const href = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = href; anchor.download = exportFilename(scheme); anchor.style.display = 'none';
        document.body.appendChild(anchor); anchor.click(); anchor.remove();
      } finally { setTimeout(() => URL.revokeObjectURL(href), 1000); }
      const dirty = Boolean(A.view && A.view.id === scheme.id && isDirty());
      toast(T(dirty ? 'exportedDirtyToast' : 'exportedToast', { name: scheme.name || T('unnamed'), rev: scheme.current_revision }), dirty ? 'warn' : 'success');
    } catch (err) { toastError(err); } finally { A.busy = false; updateFooter(); }
  }
  async function importSchemeFile(file) {
    if (A.busy || A.applying) { toast(T('busyPleaseWait'), 'warn'); return; }
    const limitKiB = 200;
    if (!/\.json$/i.test(String(file.name || ''))) { toast(T('importNotJson'), 'error'); return; }
    if (Number(file.size) > limitKiB * 1024) { toast(T('importTooLarge', { limit: limitKiB }), 'error'); return; }
    let payload;
    try {
      let text = await file.text(); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      payload = JSON.parse(text);
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('not an object');
    } catch (_) { toast(T('importInvalidJson'), 'error'); return; }
    if (A.busy || A.applying) { toast(T('busyPleaseWait'), 'warn'); return; }
    A.busy = true; showBusy(T('importing')); updateFooter();
    try {
      const res = await api('/api/scheme-import', { export: payload });
      const imported = res.view;
      toast(T('importedToast', { name: imported.revision.scheme.name || T('unnamed'), rev: imported.revision.revision }), 'success');
      await refreshStateOnly();
    } catch (err) { toastError(err); } finally { A.busy = false; hideBusy(); updateFooter(); }
  }
  function schemeNameProblem(value) {
    const text = String(value || '');
    return !text.trim() || text.length > 80 ? T('schemeNameError') : '';
  }
  function openSchemeInfoDialog() {
    if (!A.draft || $('scheme-info-dialog').open) return;
    const name = $('scheme-name'); const note = $('scheme-note');
    name.value = A.draft.name || ''; note.value = A.draft.note || '';
    name.placeholder = T('schemeNamePlaceholder');
    name.classList.remove('invalid'); name.setAttribute('aria-invalid', 'false');
    $('scheme-name-error').textContent = ''; $('scheme-name-error').hidden = true;
    $('scheme-info-dialog').showModal();
    try { name.focus(); name.select(); } catch (_) {}
  }
  function saveSchemeInfoDialog() {
    if (!A.draft) return;
    const name = $('scheme-name'); const problem = schemeNameProblem(name.value);
    const error = $('scheme-name-error');
    name.classList.toggle('invalid', Boolean(problem)); name.setAttribute('aria-invalid', problem ? 'true' : 'false');
    error.textContent = problem; error.hidden = !problem;
    if (problem) { try { name.focus(); } catch (_) {} return; }
    A.draft.name = name.value; A.draft.note = $('scheme-note').value;
    closeDialog('scheme-info-dialog');
    renderCanvas(); updateFooter();
  }
  function outputNameProblem(o, value) {
    const text = String(value || '');
    if (o && o.enabled && !text.trim()) return T('v.nameRequired');
    return text.length > 48 ? T('v.nameLong') : '';
  }
  function openOutputNameDialog(n) {
    if (!A.draft || $('output-name-dialog').open) return;
    const o = outputOf(n); if (!o) return;
    A.nameEditOutput = n;
    const input = $('output-name'); input.value = o.name || ''; input.placeholder = T('outputDefault', { n });
    input.classList.remove('invalid'); input.setAttribute('aria-invalid', 'false');
    $('output-name-error').textContent = ''; $('output-name-error').hidden = true;
    $('output-name-dialog').showModal();
    try { input.focus(); input.select(); } catch (_) {}
  }
  function saveOutputNameDialog() {
    if (!A.draft) return;
    const o = outputOf(A.nameEditOutput); if (!o) { closeDialog('output-name-dialog'); return; }
    const input = $('output-name'); const problem = outputNameProblem(o, input.value);
    const error = $('output-name-error');
    input.classList.toggle('invalid', Boolean(problem)); input.setAttribute('aria-invalid', problem ? 'true' : 'false');
    error.textContent = problem; error.hidden = !problem;
    if (problem) { try { input.focus(); } catch (_) {} return; }
    o.name = input.value;
    closeDialog('output-name-dialog');
    renderCanvas(); renderInspector();
  }
  function openCopyDialog() {
    const source = outputOf(A.selected);
    if (!A.draft || !source) return;
    const sourceHasErrors = Object.keys(computeErrors()).some((key) => key.split('-').includes(String(source.output)));
    if (sourceHasErrors) { toast(T('fixErrorsFirst'), 'warn'); return; }
    A.copySource = source.output; A.copyTargets = [];
    A.copyFields = COPY_FIELDS.map((field) => field.key);
    $('copy-intro').textContent = T('copyIntro', { name: outputName(source) });
    $('copy-confirm').textContent = T('copyConfirm');
    renderCopyFields();
    renderCopyTargets();
    $('copy-dialog').showModal();
  }
  function renderCopyFields() {
    const list = $('copy-fields'); clear(list);
    list.setAttribute('aria-label', T('copyFieldsLabel'));
    for (const field of COPY_FIELDS) {
      const checked = A.copyFields.includes(field.key);
      const input = h('input', { type: 'checkbox', id: `copy-field-${field.key}`, checked, onchange: (event) => {
        if (event.target.checked) { if (!A.copyFields.includes(field.key)) A.copyFields.push(field.key); }
        else A.copyFields = A.copyFields.filter((key) => key !== field.key);
        event.target.closest('.copy-field').classList.toggle('is-selected', event.target.checked);
        updateCopySummary();
      } });
      list.appendChild(h('label', { class: `copy-field${checked ? ' is-selected' : ''}`, for: `copy-field-${field.key}` }, input, h('span', { text: T(field.labelKey) })));
    }
  }
  function renderCopyTargets() {
    const list = $('copy-targets'); clear(list); A.copyTargets = [];
    if (!A.draft) return;
    const targets = visibleOutputs().slice().sort((a, b) => a.output - b.output).filter((item) => item.output !== A.copySource);
    for (const target of targets) {
      const n = target.output;
      const checkbox = h('input', { type: 'checkbox', value: String(n), 'aria-label': T('copyTargetAria', { n, name: outputName(target) }), onchange: (event) => {
        if (event.target.checked) { if (!A.copyTargets.includes(n)) A.copyTargets.push(n); }
        else A.copyTargets = A.copyTargets.filter((value) => value !== n);
        event.target.closest('.copy-target').classList.toggle('is-selected', event.target.checked);
        updateCopySummary();
      } });
      const status = h('span', { class: `copy-target-state${target.enabled ? ' is-on' : ''}`, text: target.enabled ? T('copyEnabled') : T('copyDisabled') });
      list.appendChild(h('label', { class: 'copy-target' }, checkbox,
        h('span', { class: 'copy-target-text' }, h('strong', { text: `OUT ${String(n).padStart(2, '0')} · ${outputName(target)}` }), h('small', { text: sourceShort(target.source) })), status));
    }
    updateCopySummary();
  }
  function updateCopySummary() {
    const count = A.copyTargets.length; const hasFields = A.copyFields.length > 0;
    $('copy-confirm').disabled = count === 0 || !hasFields;
    $('copy-summary').textContent = !hasFields ? T('copySummaryNoFields') : count ? T('copySummaryTargets', { count }) : T('copySummaryNone');
  }
  function applyCopySettings() {
    const source = outputOf(A.copySource);
    if (!source) { closeDialog('copy-dialog'); return; }
    const targets = A.copyTargets.map(outputOf).filter(Boolean);
    const keys = COPY_FIELDS.map((field) => field.key).filter((key) => A.copyFields.includes(key));
    if (!targets.length || !keys.length) { updateCopySummary(); return; }
    // Output identity, routing and on/off state are topology, not tuning. Only
    // the sound-shaping fields ticked by the user travel to a parallel channel.
    for (const target of targets) {
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(source, key)) target[key] = clone(source[key]);
        else delete target[key];
      }
      for (const key of Object.keys(A.inputErrors)) if (key.split('-').includes(String(target.output))) delete A.inputErrors[key];
    }
    closeDialog('copy-dialog');
    renderInspector(); renderCanvas(); updateFooter();
    toast(T('copyToast', { name: outputName(source), count: targets.length }), 'success');
  }

  // ------------------------------- validation --------------------------------
  function parseNum(raw) {
    if (typeof raw === 'number') return raw;
    const value = String(raw == null ? '' : raw).trim().replace(',', '.');
    if (value === '') return NaN;
    return Number(value);
  }
  function sampleRate() {
    const selected = A.state && A.state.selected;
    return Number(selected && selected.rate) || 48000;
  }
  function filterOrderValid(family, order) {
    return Number.isInteger(order) && order >= (family === 'linkwitz_riley' ? 2 : 1) && order <= 16 && (family !== 'linkwitz_riley' || order % 2 === 0);
  }
  function filterFamilyLabel(family) {
    return family === 'butterworth' ? 'BW' : 'LR';
  }
  function filterShort(family, order) {
    return `${filterFamilyLabel(family)}${order}`;
  }
  // The server accepts only the edges present in the selected range kind.
  // carry forward an existing edge's filter settings only when that edge remains.
  function rangeAfterKind(oldRange, kind) {
    if (!RANGE_KINDS.includes(kind)) return null;
    const old = oldRange && typeof oldRange === 'object' ? oldRange : {};
    const next = { kind };
    if (kind === 'lowpass' || kind === 'bandpass') next.high_hz = Number.isFinite(old.high_hz) ? old.high_hz : 2000;
    if (kind === 'highpass' || kind === 'bandpass') next.low_hz = Number.isFinite(old.low_hz) ? old.low_hz : 20;
    if (kind === 'bandpass' && next.low_hz >= next.high_hz) { next.low_hz = Math.min(next.low_hz, 20); next.high_hz = Math.max(next.high_hz, 20000); }
    for (const edge of ['low', 'high']) {
      if (!(`${edge}_hz` in next)) continue;
      const family = FILTER_TYPES.includes(old[`${edge}_type`]) ? old[`${edge}_type`] : 'linkwitz_riley';
      const order = old[`${edge}_order`];
      next[`${edge}_type`] = family;
      next[`${edge}_order`] = filterOrderValid(family, order) ? order : 4;
    }
    return next;
  }
  function computeErrors() {
    const errs = Object.assign({}, A.inputErrors);
    if (!A.draft) return errs;
    if (!String(A.draft.name || '').trim() || String(A.draft.name).length > 80) errs.schemeName = T('schemeNameError');
    const outputs = visibleOutputs();
    if (!outputs.some((output) => output.enabled)) errs.outputs = T('v.outputsRequired');
    if ((A.draft.outputs || []).some((output) => output.output > CHANNEL_COUNT && output.enabled)) errs.outputs = T('v.outputsNotAvailable', { count: CHANNEL_COUNT });
    for (const o of outputs) {
      const n = o.output; const enabled = Boolean(o.enabled);
      if (enabled && !String(o.name || '').trim()) errs[`name-${n}`] = T('v.nameRequired');
      else if (String(o.name || '').length > 48) errs[`name-${n}`] = T('v.nameLong');
      if (enabled && !SOURCES.includes(o.source)) errs[`source-${n}`] = T('v.sourceRequired');
      const r = o.range || {};
      if (!RANGE_KINDS.includes(r.kind)) { errs[`range-${n}`] = T('v.rangeKind'); continue; }
      if (r.kind === 'highpass' || r.kind === 'bandpass') {
        if (!Number.isFinite(r.low_hz)) errs[`low-${n}`] = T('v.numberInvalid');
        else if (r.low_hz < 20 || r.low_hz > 20000) errs[`low-${n}`] = T('v.rangeBounds');
        else if (r.low_hz >= sampleRate() / 2) errs[`low-${n}`] = T('v.rangeNyquist');
      }
      if (r.kind === 'lowpass' || r.kind === 'bandpass') {
        if (!Number.isFinite(r.high_hz)) errs[`high-${n}`] = T('v.numberInvalid');
        else if (r.high_hz < 20 || r.high_hz > 20000) errs[`high-${n}`] = T('v.rangeBounds');
        else if (r.high_hz >= sampleRate() / 2) errs[`high-${n}`] = T('v.rangeNyquist');
      }
      if (r.kind === 'bandpass' && Number.isFinite(r.low_hz) && Number.isFinite(r.high_hz) && r.low_hz >= r.high_hz) errs[`low-${n}`] = T('v.rangeOrder');
      for (const edge of ['low', 'high']) {
        // Older revisions predate selectable filters.  They keep the LR4
        // response they were created with; the editor fills both fields when
        // the user changes the range or selects a different filter.
        const family = r[`${edge}_type`] === undefined ? 'linkwitz_riley' : r[`${edge}_type`];
        const order = r[`${edge}_order`] === undefined ? 4 : r[`${edge}_order`];
        if (!FILTER_TYPES.includes(family)) errs[`filtertype-${edge}-${n}`] = T('v.filterType');
        if (!filterOrderValid(family, order)) errs[`filterorder-${edge}-${n}`] = T('v.filterOrder');
      }
      const eq = Array.isArray(o.eq) ? o.eq : [];
      if (eq.length > MAX_EQ_BANDS) errs[`eq-${n}-limit`] = T('v.eqLimit');
      eq.forEach((band, index) => {
        const prefix = `eq-${n}-${index}`;
        if (!EQ_TYPES.includes(band.type)) errs[`${prefix}-type`] = T('v.eqType');
        if (!Number.isFinite(band.freq_hz) || band.freq_hz < 20 || band.freq_hz > 20000) errs[`${prefix}-freq_hz`] = T('v.eqFrequency');
        else if (band.freq_hz >= sampleRate() / 2) errs[`${prefix}-freq_hz`] = T('v.eqNyquist');
        if (!Number.isFinite(band.gain_db) || band.gain_db < -24 || band.gain_db > 24) errs[`${prefix}-gain_db`] = T('v.eqGain');
        if (!Number.isFinite(band.q) || band.q < 0.1 || band.q > 20) errs[`${prefix}-q`] = T('v.eqQ');
      });
      const compressor = o.compressor;
      if (compressor && typeof compressor === 'object') {
        if (!Number.isFinite(compressor.threshold_db) || compressor.threshold_db < -60 || compressor.threshold_db > 0) errs[`comp-${n}-threshold_db`] = T('v.threshold');
        if (!Number.isFinite(compressor.ratio) || compressor.ratio < 1 || compressor.ratio > 20) errs[`comp-${n}-ratio`] = T('v.ratio');
        if (!Number.isFinite(compressor.attack_ms) || compressor.attack_ms < 0.1 || compressor.attack_ms > 1000) errs[`comp-${n}-attack_ms`] = T('v.attack');
        if (!Number.isFinite(compressor.release_ms) || compressor.release_ms < 1 || compressor.release_ms > 5000) errs[`comp-${n}-release_ms`] = T('v.release');
        if (!Number.isFinite(compressor.makeup_gain_db) || compressor.makeup_gain_db < -24 || compressor.makeup_gain_db > 24) errs[`comp-${n}-makeup_gain_db`] = T('v.makeup');
      }
      if (!Number.isFinite(o.gain_db) || o.gain_db < -24 || o.gain_db > 6) errs[`gain-${n}`] = T('v.gainRange');
      if (!Number.isFinite(o.delay_ms) || o.delay_ms < 0 || o.delay_ms > 20) errs[`delay-${n}`] = T('v.delayRange');
    }
    return errs;
  }
  function refreshInvalidMarks() {
    const errs = computeErrors();
    for (const scope of [$('inspector'), $('section-body')]) {
      if (!scope) continue;
      for (const input of scope.querySelectorAll('[data-field]')) {
        input.classList.toggle('invalid', Boolean(errs[input.getAttribute('data-field')]));
        input.setAttribute('aria-invalid', errs[input.getAttribute('data-field')] ? 'true' : 'false');
      }
      for (const node of scope.querySelectorAll('[data-err-for]')) {
        const message = errs[node.getAttribute('data-err-for')] || '';
        node.textContent = message; node.hidden = !message;
      }
      for (const node of scope.querySelectorAll('[data-warn-for]')) {
        const number = Number(node.getAttribute('data-warn-for').split('-')[1]); const o = outputOf(number);
        node.hidden = !(o && Number(o.gain_db) > 0);
      }
    }
    const o = outputOf(A.selected); const distance = $('delay-distance');
    if (distance && o) distance.textContent = T('delayDistance', { cm: fmtNum(Number(o.delay_ms) * 34.3, 1) });
  }

  // ------------------------------ canvas rendering ----------------------------
  function renderCanvas() {
    if (!A.draft) return;
    renderSchemeSource();
    renderSignal(); renderGraph(); updateFooter();
    $('scheme-title-text').textContent = String(A.draft.name || '').trim() || T('unnamed');
    const nameInput = $('scheme-name');
    if (document.activeElement !== nameInput) nameInput.value = A.draft.name || '';
  }
  function selectOutput(n) {
    const inspector = $('inspector');
    A.selected = n;
    updateSignalSelection(); renderGraph(); renderInspector(); updateFooter();
    if (window.matchMedia && window.matchMedia('(max-width: 1020px)').matches) {
      try { inspector.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (_) {}
    }
  }
  function updateInspectorRuntime() {
    const panel = $('inspector-live'); if (!panel) return;
    const n = Number(panel.getAttribute('data-output')); const ready = runtimeReady(); const live = runtimeOutput(n);
    const draft = outputOf(n); const draftEnabled = Boolean(draft && draft.enabled);
    const liveEnabled = Boolean(live && live.enabled !== false);
    const meterVisible = draftEnabled && liveEnabled;
    const test = runtimeTest();
    const activeTest = outputInTest(n);
    const busyHere = testBusyAt(`output:${n}`);
    const muted = Boolean(live && live.mute) || outputSourceMuted(draft); const rms = live && Number.isFinite(Number(live.rms)) ? Number(live.rms) : null;
    const silent = !ready || !live || !meterVisible || muted || rms === null || rms <= -90;
    const pct = silent || rms === null ? 0 : meterPct(rms);
    panel.style.setProperty('--live-rms', `${pct.toFixed(1)}%`);
    panel.classList.toggle('is-muted', muted && meterVisible); panel.classList.toggle('is-testing', activeTest); panel.classList.toggle('is-offline', !ready);
    panel.classList.toggle('is-inactive', !meterVisible);
    const meter = $('inspector-live-meter');
    meter.classList.toggle('silent', silent); meter.classList.toggle('muted', muted);
    meter.setAttribute('aria-valuenow', String(silent ? -72 : Math.max(-72, Math.min(0, Math.round(rms)))));
    meter.setAttribute('aria-valuetext', activeTest ? `${T('testShort')} ${runtimeSeconds(A.runtime)}` : muted ? T('muteAction') : !meterVisible ? T('copyDisabled') : !ready ? T('liveUnavailable') : rms === null || rms <= -90 ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`);
    const value = $('inspector-live-value');
    value.textContent = !ready ? '—' : activeTest ? T('testShort') : !meterVisible ? '—' : muted ? T('muteAction') : rms === null || rms <= -90 ? T('noSignal') : `${fmtNum(rms, 1)} ${T('dbfs')}`;
  }
  function toggleOutput(n, enabled) {
    const o = outputOf(n); if (!o) return;
    if (!enabled && o.enabled && !visibleOutputs().some((other) => other.output !== o.output && other.enabled)) {
      toast(T('v.outputsRequired'), 'error'); renderInspector(); return;
    }
    o.enabled = Boolean(enabled);
    if (o.enabled) { if (!SOURCES.includes(o.source)) o.source = 'L'; if (!o.name) o.name = ''; }
    renderCanvas(); renderInspector();
  }
  // Two rows of output cubes. Odd outputs sit on top, even ones below, four columns each.
  // A CSS grid adapts the cubes to the available width; the wires are measured from those
  // rendered boxes, with the L and R buses running through the gap between the rows.
  function signalPlace(n) {
    const index = Math.max(0, Math.min(CHANNEL_COUNT - 1, Number(n) - 1));
    return { row: index % 2 === 0 ? 'top' : 'bottom', col: Math.floor(index / 2) };
  }
  function liveIcon(kind) {
    const svg = S('svg', { viewBox: '0 0 24 24', class: `live-icon live-icon-${kind}`, 'aria-hidden': 'true', focusable: 'false' });
    if (kind === 'mute') {
      svg.appendChild(S('rect', { class: 'check-box', x: 4, y: 4, width: 16, height: 16, rx: 3 }));
      svg.appendChild(S('path', { class: 'check-mark', d: 'M7.5 12.2l3.1 3.1 6-6.3' }));
    } else if (kind === 'test') {
      svg.appendChild(S('path', { d: 'M2.5 12h3M6.5 8v8M10 4.5v15M14 7v10M18 9v6M21.5 12h-1' }));
    }
    return svg;
  }
  function signalRoundedPath(points) {
    const radius = 12; const count = points.length;
    const parts = [`M ${points[0][0]} ${points[0][1]}`];
    for (let i = 1; i < count - 1; i += 1) {
      const [px, py] = points[i - 1]; const [cx, cy] = points[i]; const [nx, ny] = points[i + 1];
      const inLen = Math.hypot(cx - px, cy - py); const outLen = Math.hypot(nx - cx, ny - cy);
      const rr = Math.min(radius, inLen / 2, outLen / 2);
      const ax = cx - (cx - px) / inLen * rr; const ay = cy - (cy - py) / inLen * rr;
      const bx = cx + (nx - cx) / outLen * rr; const by = cy + (ny - cy) / outLen * rr;
      parts.push(`L ${ax} ${ay}`, `Q ${cx} ${cy} ${bx} ${by}`);
    }
    const last = points[count - 1];
    parts.push(`L ${last[0]} ${last[1]}`);
    return parts.join(' ');
  }
  function signalGeometry(map) {
    const bounds = map.getBoundingClientRect();
    if (bounds.width < 1 || bounds.height < 1) return null;
    const box = (element) => {
      const r = element.getBoundingClientRect();
      return {
        left: r.left - bounds.left, right: r.right - bounds.left, top: r.top - bounds.top, bottom: r.bottom - bounds.top,
        width: r.width, height: r.height, cx: r.left - bounds.left + r.width / 2, cy: r.top - bounds.top + r.height / 2,
      };
    };
    const inputs = {};
    for (const lane of ['L', 'R']) {
      const element = map.querySelector(`.signal-input.lane-${lane.toLowerCase()}`);
      if (element) inputs[lane] = box(element);
    }
    const nodes = new Map(); const top = []; const bottom = [];
    for (const element of map.querySelectorAll('.signal-node')) {
      const rect = box(element);
      nodes.set(Number(element.getAttribute('data-output')), rect);
      (element.classList.contains('row-top') ? top : bottom).push(rect);
    }
    if (!inputs.L || !inputs.R || nodes.size !== CHANNEL_COUNT || !top.length || !bottom.length) return null;
    const topBottom = Math.max(...top.map((rect) => rect.bottom));
    const bottomTop = Math.min(...bottom.map((rect) => rect.top));
    const gap = Math.max(0, bottomTop - topBottom);
    const inputRight = Math.max(inputs.L.right, inputs.R.right);
    const firstLeft = Math.min(...[...nodes.values()].map((rect) => rect.left));
    const columnGap = Math.max(0, firstLeft - inputRight);
    const trunkX = inputRight + Math.min(Math.max(4, columnGap * .6), Math.max(1, columnGap - 2));
    return {
      width: bounds.width, height: bounds.height, inputs, nodes, trunkX,
      busL: topBottom + gap * .33, busR: bottomTop - gap * .37,
    };
  }
  function signalBranches(outputs, layout) {
    const placed = [];
    const conflicts = (x, low, high) => placed.some((b) => Math.abs(b.x - x) < 12 && Math.max(low, b.low) < Math.min(high, b.high));
    for (const o of outputs) {
      if (!o.enabled) continue;
      const lanes = o.source === 'sum' ? ['L', 'R'] : (o.source === 'L' || o.source === 'R') ? [o.source] : [];
      if (!lanes.length) continue;
      const { row } = signalPlace(o.output);
      const rect = layout.nodes.get(o.output);
      if (!rect) continue;
      const targetY = row === 'top' ? rect.bottom : rect.top;
      const pad = Math.max(8, Math.min(16, rect.width * .07));
      const shiftStep = Math.max(7, rect.width * .075);
      for (const lane of lanes) {
        const busY = lane === 'L' ? layout.busL : layout.busR;
        const low = Math.min(busY, targetY); const high = Math.max(busY, targetY);
        // A sum gets two separate entry points on the cube, as in the approved preview.
        const offset = lanes.length === 2 ? (row === 'top' ? (lane === 'L' ? -rect.width * .18 : rect.width * .072) : (lane === 'L' ? rect.width * .18 : -rect.width * .072)) : 0;
        const base = rect.cx + offset;
        let x = base;
        // If two branches would overlap vertically, shift one sideways while keeping it on its cube.
        for (let i = 0; i <= 12; i += 1) {
          const magnitude = Math.ceil(i / 2) * shiftStep;
          const candidate = base + (i === 0 ? 0 : i % 2 ? magnitude : -magnitude);
          if (candidate < rect.left + pad || candidate > rect.right - pad) continue;
          if (!conflicts(candidate, low, high)) { x = candidate; break; }
        }
        placed.push({ output: o.output, lane, row, x, targetY, busY, low, high });
      }
    }
    return placed;
  }
  function drawSignalWires() {
    const map = $('signal-map');
    const layout = signalGeometry(map);
    if (!layout) return;
    const outputs = visibleOutputs().slice().sort((a, b) => a.output - b.output);
    const branches = signalBranches(outputs, layout);
    const hasLane = (lane) => branches.some((b) => b.lane === lane);
    const wires = S('svg', { class: 'signal-wires', viewBox: `0 0 ${layout.width} ${layout.height}`, 'aria-hidden': 'true' });
    for (const lane of ['L', 'R']) {
      const laneBranches = branches.filter((b) => b.lane === lane);
      if (!laneBranches.length) continue;
      const input = layout.inputs[lane];
      const busY = lane === 'L' ? layout.busL : layout.busR;
      const endX = Math.max(...laneBranches.map((b) => b.x));
      wires.appendChild(S('path', { class: `signal-wire lane-${lane.toLowerCase()}`, d: signalRoundedPath([[input.right, input.cy], [layout.trunkX, input.cy], [layout.trunkX, busY], [endX, busY]]) }));
    }
    for (const b of branches) wires.appendChild(S('line', { class: `signal-wire lane-${b.lane.toLowerCase()}`, x1: b.x, y1: b.busY, x2: b.x, y2: b.targetY }));
    const dots = new Map();
    const addDot = (x, y, lane, r) => { const key = `${x}|${y}|${lane}`; if (!dots.has(key)) dots.set(key, { x, y, lane, r }); };
    for (const lane of ['L', 'R']) {
      if (hasLane(lane)) addDot(layout.inputs[lane].right, layout.inputs[lane].cy, lane, 4.6);
    }
    for (const b of branches) { addDot(b.x, b.busY, b.lane, 3.2); addDot(b.x, b.targetY, b.lane, 4.2); }
    for (const dot of dots.values()) wires.appendChild(S('circle', { class: `signal-port lane-${dot.lane.toLowerCase()}`, cx: dot.x, cy: dot.y, r: dot.r }));
    const previous = map.querySelector('.signal-wires');
    if (previous) previous.replaceWith(wires); else map.insertBefore(wires, map.firstChild);
  }
  function updateSignalSelection() {
    for (const node of $('signal-map').querySelectorAll('.signal-node')) {
      const n = Number(node.getAttribute('data-output'));
      const on = n === A.selected;
      const o = outputOf(n);
      node.classList.toggle('selected', on);
      node.setAttribute('aria-pressed', on ? 'true' : 'false');
      node.setAttribute('aria-label', T('tuneOutput', { n, name: outputName(o) }));
    }
  }
  function renderSignal() {
    const map = $('signal-map'); clear(map);
    const columns = Math.max(1, Math.ceil(CHANNEL_COUNT / 2));
    map.style.setProperty('--signal-output-columns', String(columns));
    map.classList.toggle('roomy', columns <= 2);
    map.classList.toggle('single-output', columns === 1);
    map.classList.toggle('three-output-columns', columns === 3);
    const outputs = visibleOutputs().slice().sort((a, b) => a.output - b.output);
    const hasLane = (lane) => outputs.some((o) => o.enabled && (o.source === 'sum' || o.source === lane));

    let on = 0;
    for (const o of outputs) if (o.enabled) on += 1;
    const off = Math.max(0, CHANNEL_COUNT - on);
    const counts = $('signal-counts'); clear(counts);
    counts.setAttribute('role', 'group'); counts.setAttribute('aria-label', T('signalCountsAria', { on, off, count: CHANNEL_COUNT }));
    counts.appendChild(h('span', { class: 'signal-count on' }, h('i', { class: 'sw', 'aria-hidden': 'true' }), h('b', { text: String(on) }), ` ${T('signalCountOn')}`));
    counts.appendChild(h('span', { class: 'signal-count off' }, h('i', { class: 'sw', 'aria-hidden': 'true' }), h('b', { text: String(off) }), ` ${T('signalCountOff')}`));

    const legend = $('signal-legend'); clear(legend);
    legend.setAttribute('role', 'list'); legend.setAttribute('aria-label', T('signalLegendAria'));
    for (const [cls, key] of [['l', 'signalLegendL'], ['r', 'signalLegendR'], ['both', 'signalLegendSum'], ['off', 'signalLegendOff']]) {
      legend.appendChild(h('span', { class: 'signal-legend-item', role: 'listitem' }, h('i', { class: `signal-key ${cls}`, 'aria-hidden': 'true' }), h('span', { text: T(key) })));
    }

    for (const lane of ['L', 'R']) {
      const row = lane === 'L' ? 'top' : 'bottom';
      map.appendChild(h('div', { class: `signal-input row-${row} lane-${lane.toLowerCase()}${hasLane(lane) ? '' : ' idle'}` },
        h('div', { class: 'signal-input-top' },
          h('span', { class: 'signal-input-letter', 'aria-hidden': 'true', text: lane }),
          h('span', { class: 'signal-input-copy' },
            h('span', { class: 'signal-input-eyebrow', text: T('signalInputEyebrow') }),
            h('span', { class: 'signal-input-sub', id: `input-format-${lane}`, text: '—' }))),
        h('div', { class: 'signal-level input-level', 'data-capture': lane, role: 'meter', 'aria-label': `${T('inputLevelLabel')} ${lane}`, 'aria-valuemin': -72, 'aria-valuemax': 0, 'aria-valuenow': -72, 'aria-valuetext': T('noSignal') },
          h('span', { class: 'signal-level-head' }, h('span', { class: 'signal-level-label', text: 'RMS' }), h('span', { class: 'signal-level-value', text: '—' })),
          h('span', { class: 'signal-level-track', 'aria-hidden': 'true' }, h('span', { class: 'signal-level-rms' }), h('span', { class: 'signal-level-peak' }))),
        h('div', { class: 'signal-live-actions signal-input-actions' },
          h('button', {
            type: 'button', class: 'signal-live-btn signal-mute', 'data-input-mute': lane, 'aria-pressed': 'false',
            'aria-label': T('muteLabel', { lane }), title: T('muteLabel', { lane }), onclick: () => toggleRuntimeInputMute(lane),
          }, liveIcon('mute'), h('span', { class: 'live-btn-label', text: T('muteAction') })),
          h('button', {
            type: 'button', class: 'signal-live-btn signal-test', 'data-input-test': lane, 'aria-pressed': 'false',
            'aria-label': T('testStartInput', { lane }), title: T('testStartInput', { lane }), onclick: () => toggleRuntimeInputTest(lane),
          }, liveIcon('test'), h('span', { class: 'live-btn-label', text: T('testAction') }))) ));
    }
    for (const o of outputs) {
      const { row, col } = signalPlace(o.output);
      const isSum = o.source === 'sum';
      let state = !o.enabled ? T('off') : isSum ? T('sourceSumShort') : T('onShort');
      if (o.enabled && o.inverted) state = T('invertedShort');
      const stateClass = `signal-state${!o.enabled ? ' off' : isSum ? ' sum' : ''}${o.enabled && o.inverted ? ' inverted' : ''}`;
      const body = [
        h('span', { class: 'signal-node-top' }, h('span', { class: 'color-dot', 'aria-hidden': 'true' }), h('span', { class: 'signal-outno', text: `OUT ${String(o.output).padStart(2, '0')}` }), h('span', { class: stateClass, text: state })),
        h('span', { class: 'signal-name', text: outputName(o) }),
        h('span', { class: 'signal-level', role: 'meter', 'aria-label': T('liveRms', { n: o.output }), 'aria-valuemin': -72, 'aria-valuemax': 0, 'aria-valuenow': -72, 'aria-valuetext': T('noSignal') },
          h('span', { class: 'signal-level-head' }, h('span', { class: 'signal-level-label', text: T('levelShort') }), h('span', { class: 'signal-level-value', text: '—' })),
          h('span', { class: 'signal-level-track', 'aria-hidden': 'true' }, h('span', { class: 'signal-level-rms' }), h('span', { class: 'signal-level-peak' }))),
      ];
      if (o.enabled) {
        const rangeActive = Boolean(o.range && RANGE_FILTER_KINDS.includes(o.range.kind));
        body.push(h('span', { class: 'signal-chips' }, h('span', { class: 'signal-chip bypass', 'data-bypass-chip': o.output, hidden: true, text: '' }), h('span', { class: `signal-chip range${rangeActive ? ' active' : ''}`, text: rangeShort(o) }), h('span', { class: 'signal-chip', text: fmtGain(o.gain_db) }), h('span', { class: 'signal-chip', text: fmtDelay(o.delay_ms) })));
      } else {
        body.push(h('span', { class: 'signal-off-hint', text: T('signalOffHint') }));
      }
      const node = h('button', {
        type: 'button', class: `signal-node channel-${o.output} row-${row} col-${col}${o.output === A.selected ? ' selected' : ''}${o.enabled ? '' : ' inactive'}`,
        'data-output': o.output, 'aria-pressed': o.output === A.selected ? 'true' : 'false', 'aria-controls': 'inspector', 'aria-label': T('tuneOutput', { n: o.output, name: outputName(o) }),
        onclick: () => selectOutput(o.output),
      }, body);
      map.appendChild(h('div', { class: `signal-node-wrap channel-${o.output} row-${row} col-${col}${o.enabled ? '' : ' inactive'}`, 'data-output': o.output }, node,
        h('div', { class: 'signal-live-actions' },
          h('button', { type: 'button', class: 'signal-live-btn signal-mute', 'data-live-mute': o.output, 'aria-pressed': 'false', title: T('muteOutputLabel', { n: o.output }), 'aria-label': T('muteOutputLabel', { n: o.output }), onclick: () => toggleRuntimeOutputMute(o.output) }, liveIcon('mute'), h('span', { class: 'live-btn-label', text: T('muteAction') })),
          h('button', { type: 'button', class: 'signal-live-btn signal-test', 'data-live-test': o.output, 'aria-pressed': 'false', title: T('testStartOutput', { n: o.output }), 'aria-label': T('testStartOutput', { n: o.output }), onclick: () => toggleRuntimeOutputTest(o.output) }, liveIcon('test'), h('span', { class: 'live-btn-label', text: T('testAction') })))));
    }
    drawSignalWires();
    updateRuntimeUI();
  }
  // Shared response maths for the main overview and the instrument dialogs.
  // These are calculated targets, not microphone measurements.
  function powerDb(level) { return level > 0 ? 10 * Math.log10(level) : -120; }
  function filterResponseDb(r, f) {
    let db = 0;
    if (r.kind === 'highpass' || r.kind === 'bandpass') {
      const fc = Number(r.low_hz), order = Number(r.low_order) || 4, family = r.low_type || 'linkwitz_riley';
      if (fc > 0) { const x = Math.pow(f / fc, family === 'butterworth' ? 2 * order : order); db += family === 'butterworth' ? powerDb(x / (1 + x)) : 2 * powerDb(x / (1 + x)); }
    }
    if (r.kind === 'lowpass' || r.kind === 'bandpass') {
      const fc = Number(r.high_hz), order = Number(r.high_order) || 4, family = r.high_type || 'linkwitz_riley';
      if (fc > 0) { const x = Math.pow(f / fc, family === 'butterworth' ? 2 * order : order); db += family === 'butterworth' ? powerDb(1 / (1 + x)) : 2 * powerDb(1 / (1 + x)); }
    }
    return db;
  }
  function bandResponseDb(band, f) {
    const fc = Number(band.freq_hz), gain = Number(band.gain_db), q = Number(band.q);
    if (!(fc > 0) || !Number.isFinite(gain) || !(q > 0)) return 0;
    const w0 = 2 * Math.PI * fc, w = 2 * Math.PI * f, w2 = w * w, w4 = w0 * w0;
    const linear = Math.pow(10, gain / 40);
    if (band.type === 'peaking') {
      const diff = w4 - w2; const peak = Math.pow(w * linear * w0 / q, 2), trough = Math.pow(w * w0 / (linear * q), 2);
      return powerDb((diff * diff + peak) / (diff * diff + trough));
    }
    const link = Math.pow(Math.sqrt(linear) * w0 / q * w, 2);
    if (band.type === 'lowshelf') {
      const num = (linear * w4 - w2) * (linear * w4 - w2) + link;
      const den = (w4 - linear * w2) * (w4 - linear * w2) + link;
      return gain / 2 + powerDb(num / den);
    }
    if (band.type === 'highshelf') {
      const num = (linear * w2 - w4) * (linear * w2 - w4) + link;
      const den = (w2 - linear * w4) * (w2 - linear * w4) + link;
      return gain / 2 + powerDb(num / den);
    }
    return 0;
  }
  function renderGraph() {
    const graph = $('graph'); const legend = $('graph-legend');
    // A pointer drag owns the live handle element. Rebuild static SVG only
    // outside a drag; during the drag move existing nodes in place so touch
    // keeps its pointer target and never receives a spurious pointercancel.
    const updating = A.eqDragging !== null && A.eqDragging !== undefined && !!graph.querySelector('.eq-handles');
    if (!updating) { clear(graph); clear(legend); }
    graph.setAttribute('class', `graph channel-${A.selected}`);
    const L = 46, R = 15, T0 = 16, B = 32, W = 880, H = 300;
    const pw = W - L - R, ph = H - T0 - B, topDb = 18, bottomDb = -48;
    const xFor = (f) => L + (Math.log10(f) - Math.log10(20)) / (Math.log10(20000) - Math.log10(20)) * pw;
    const yFor = (db) => T0 + (topDb - Math.min(topDb, Math.max(bottomDb, db))) / (topDb - bottomDb) * ph;
    if (!updating) {
      graph.appendChild(S('title', { text: T('responseTitle') }));
      for (const db of [12, 0, -12, -24, -36, -48]) {
        const y = yFor(db); graph.appendChild(S('line', { x1: L, y1: y, x2: W - R, y2: y, class: 'grid-line' }));
        graph.appendChild(S('text', { x: L - 8, y: y + 3, 'text-anchor': 'end', class: 'axis-label', text: `${db} dB` }));
      }
      for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        const x = xFor(f); graph.appendChild(S('line', { x1: x, y1: T0, x2: x, y2: H - B, class: 'grid-line' }));
        const label = f >= 1000 ? `${f / 1000}k` : String(f); graph.appendChild(S('text', { x, y: H - 10, 'text-anchor': 'middle', class: 'axis-label', text: label }));
      }
    }
    const samples = 180;
    function curveFor(o) {
      const pts = []; const r = o.range || { kind: 'full' };
      for (let i = 0; i < samples; i += 1) {
        const f = 20 * Math.pow(1000, i / (samples - 1)); let db = Number(o.gain_db) || 0;
        db += filterResponseDb(r, f);
        for (const band of (Array.isArray(o.eq) ? o.eq : [])) if (band.enabled) db += bandResponseDb(band, f);
        if (o.compressor && o.compressor.enabled) db += Number(o.compressor.makeup_gain_db) || 0;
        pts.push(`${i === 0 ? 'M' : 'L'}${xFor(f).toFixed(1)},${yFor(Math.max(bottomDb, db)).toFixed(1)}`);
      }
      return pts.join(' ');
    }
    const visible = visibleOutputs();
    const ordered = visible.filter((o) => o.enabled && o.output !== A.selected).concat(visible.filter((o) => o.enabled && o.output === A.selected));
    const curves = [];
    for (const o of ordered) {
      const d = curveFor(o); if (!d) continue; curves.push({ o, d });
      if (updating) { const path = graph.querySelector(`.curve-${o.output}`); if (path) path.setAttribute('d', d); }
      else graph.appendChild(S('path', { d, class: `curve curve-${o.output}${o.output === A.selected ? ' selected' : ''}` }));
    }
    const active = outputOf(A.selected);
    const handles = active && active.enabled && Array.isArray(active.eq) ? active.eq.map((band, index) => ({ band, index })).filter((item) => item.band.enabled && Number.isFinite(Number(item.band.freq_hz)) && Number.isFinite(Number(item.band.gain_db))) : [];
    if (handles.length) {
      const layer = updating ? null : S('g', { class: 'eq-handles' });
      for (const { band, index } of handles) {
        const freq = Math.min(20000, Math.max(20, Number(band.freq_hz))); const gain = Math.min(topDb, Math.max(bottomDb, Number(band.gain_db)));
        const x = xFor(freq); const y = yFor(gain);
        const label = T('eqHandle', { n: index + 1, freq: fmtNum(freq, 0), gain: fmtNum(Number(band.gain_db), 1) });
        if (updating) {
          const handle = layer ? null : graph.querySelector(`.eq-handle[data-eq-index="${index}"]`);
          if (!handle) continue;
          handle.setAttribute('class', `eq-handle${A.eqDragging === index ? ' dragging' : ''}`);
          handle.setAttribute('aria-label', label);
          for (const part of ['hit', 'ring']) { const circle = handle.querySelector(`.eq-handle-${part}`); if (circle) { circle.setAttribute('cx', x); circle.setAttribute('cy', y); } }
          const number = handle.querySelector('.eq-handle-num'); if (number) { number.setAttribute('x', x); number.setAttribute('y', y + 4); }
          const title = handle.querySelector('title'); if (title) title.textContent = label;
          continue;
        }
        const handle = S('g', { class: `eq-handle${A.eqDragging === index ? ' dragging' : ''}`, 'data-eq-index': index, role: 'img', 'aria-label': label });
        handle.appendChild(S('circle', { class: 'eq-handle-hit', cx: x, cy: y, r: 27 }));
        handle.appendChild(S('circle', { class: 'eq-handle-ring', cx: x, cy: y, r: 11 }));
        handle.appendChild(S('text', { class: 'eq-handle-num', x, y: y + 4, 'text-anchor': 'middle', text: String(index + 1) }));
        handle.appendChild(S('title', { text: label }));
        handle.addEventListener('pointerdown', (event) => beginEqDrag(event, active, index));
        layer.appendChild(handle);
      }
      if (layer) graph.appendChild(layer);
    }
    if (!updating) {
      const dragHint = $('eq-drag-hint');
      if (dragHint) { dragHint.hidden = !handles.length; dragHint.textContent = handles.length ? T('eqDragHint') : ''; }
      if (!curves.length) graph.appendChild(S('text', { x: L + pw / 2, y: T0 + ph / 2, 'text-anchor': 'middle', class: 'axis-label', text: T('reviewNoOutputs') }));
      for (const o of visible) {
        legend.appendChild(h('button', { type: 'button', class: `legend-item channel-${o.output}${o.output === A.selected ? ' selected' : ''}${o.enabled ? '' : ' off'}`, title: T('openOutput', { n: o.output }), onclick: () => selectOutput(o.output) }, h('span', { class: 'legend-swatch' }), h('span', { text: `${o.output} ${outputName(o)}` })));
      }
      const graphDesc = $('graph-desc');
      if (graphDesc) graphDesc.textContent = T('graphCaption');
    }
  }
  function beginEqDrag(event, output, index, sourceGraph) {
    if (event.button !== undefined && event.button !== 0 && event.pointerType !== 'touch') return;
    const graph = sourceGraph || $('graph'); const band = output && Array.isArray(output.eq) ? output.eq[index] : null;
    if (!graph || !band) return;
    event.preventDefault();
    const n = output.output; const pointerId = event.pointerId;
    const inSettings = graph.id === 'eq-settings-graph';
    const geometry = inSettings
      ? { W: 600, H: 226, L: 48, R: 18, T: 16, B: 32, topDb: 24, bottomDb: -24 }
      : { W: 880, H: 300, L: 46, R: 15, T: 16, B: 32, topDb: 18, bottomDb: -48 };
    // A move re-renders the SVG bands. Keep touch capture on the stable graph
    // itself: the browser would cancel an implicit capture held by a removed
    // handle element after the first move.
    try { graph.setPointerCapture(pointerId); } catch (_) { /* synthetic mouse events */ }
    A.eqDragging = index;
    document.body.classList.add('eq-dragging');
    const guardTouch = (touchEvent) => { if (touchEvent.cancelable) touchEvent.preventDefault(); };
    window.addEventListener('touchmove', guardTouch, { passive: false });
    const maxFreq = Math.min(20000, Math.floor((sampleRate() / 2 - 1) / 10) * 10);
    const apply = (moveEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      moveEvent.preventDefault();
      const rect = graph.getBoundingClientRect(); if (rect.width < 1 || rect.height < 1) return;
      const x = (moveEvent.clientX - rect.left) / rect.width * geometry.W; const y = (moveEvent.clientY - rect.top) / rect.height * geometry.H;
      const tx = Math.min(1, Math.max(0, (x - geometry.L) / (geometry.W - geometry.L - geometry.R))); const ty = Math.min(1, Math.max(0, (y - geometry.T) / (geometry.H - geometry.T - geometry.B)));
      const raw = 20 * Math.pow(1000, tx);
      let freq = raw < 100 ? Math.round(raw * 10) / 10 : raw < 1000 ? Math.round(raw) : Math.floor(raw / 10) * 10;
      freq = Math.min(maxFreq, Math.max(20, freq));
      const gain = Math.round((geometry.topDb - ty * (geometry.topDb - geometry.bottomDb)) * 10) / 10;
      band.freq_hz = freq; band.gain_db = Math.min(24, Math.max(-24, gain));
      const prefix = `eq-${n}-${index}`;
      delete A.inputErrors[`${prefix}-freq_hz`]; delete A.inputErrors[`${prefix}-gain_db`];
      const scope = inSettings ? $('section-body') : $('inspector');
      const freqInput = scope ? scope.querySelector(`[data-field="${prefix}-freq_hz"]`) : null; const gainInput = scope ? scope.querySelector(`[data-field="${prefix}-gain_db"]`) : null;
      if (freqInput) freqInput.value = String(band.freq_hz);
      if (gainInput) gainInput.value = String(band.gain_db);
      renderGraph(); if (inSettings) renderEqSettingsGraph(); refreshSectionCards(); refreshInvalidMarks(); updateFooter();
    };
    const finish = (upEvent) => {
      if (upEvent && upEvent.pointerId !== undefined && upEvent.pointerId !== pointerId) return;
      window.removeEventListener('pointermove', apply);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('touchmove', guardTouch);
      try { if (graph.hasPointerCapture(pointerId)) graph.releasePointerCapture(pointerId); } catch (_) { /* already released */ }
      A.eqDragging = null;
      document.body.classList.remove('eq-dragging');
      renderGraph(); if (inSettings && $('eq-settings-graph')) renderEqSettingsGraph(); refreshSectionCards();
    };
    window.addEventListener('pointermove', apply, { passive: false });
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    renderGraph();
  }
  // --------------------------- inspector rendering ----------------------------
  function fieldShell(labelFor, labelText, controls, key, warningKey) {
    const errs = computeErrors(); const err = key ? errs[key] : undefined;
    return h('div', { class: 'field' }, h('label', { for: labelFor, text: labelText }), controls, h('p', { class: 'field-error', 'data-err-for': key || '', hidden: !err, text: err || '' }), warningKey ? h('p', { class: 'field-warning', 'data-warn-for': warningKey, hidden: !(Number((outputOf(A.selected) || {}).gain_db) > 0), text: T('gainWarning') }) : null);
  }
  function crossoverEditor(o, n, errs) {
    const r = o.range || {};
    const controls = h('div', { class: 'crossover-fields' });
    for (const edge of ['low', 'high']) {
      if (!((edge === 'low' && (r.kind === 'highpass' || r.kind === 'bandpass')) || (edge === 'high' && (r.kind === 'lowpass' || r.kind === 'bandpass')))) continue;
      const edgeLabel = T(edge === 'low' ? 'lowFilterLabel' : 'highFilterLabel');
      const family = FILTER_TYPES.includes(r[`${edge}_type`]) ? r[`${edge}_type`] : 'linkwitz_riley';
      const order = filterOrderValid(family, r[`${edge}_order`]) ? r[`${edge}_order`] : 4;
      const typeKey = `filtertype-${edge}-${n}`, orderKey = `filterorder-${edge}-${n}`;
      const typeSelect = h('select', { 'aria-label': T('filterTypeAria', { edge: edgeLabel }), 'data-field': typeKey, class: errs[typeKey] ? 'invalid' : '', onchange: (event) => {
        if (!FILTER_TYPES.includes(event.target.value)) return;
        r[`${edge}_type`] = event.target.value;
        let nextOrder = Number(r[`${edge}_order`]) || 4;
        if (!filterOrderValid(event.target.value, nextOrder)) nextOrder = event.target.value === 'butterworth' ? nextOrder - 1 || 1 : nextOrder + 1 <= 16 ? nextOrder + 1 : 16;
        r[`${edge}_order`] = nextOrder;
        delete A.inputErrors[typeKey]; delete A.inputErrors[orderKey];
        refreshEditorStructure();
      } }, FILTER_TYPES.map((value) => h('option', { value, selected: value === family, text: value === 'butterworth' ? T('filterFamilyButterworth') : T('filterFamilyLinkwitzRiley') })));
      const orders = family === 'linkwitz_riley' ? [2, 4, 6, 8, 10, 12, 14, 16] : Array.from({ length: 16 }, (_, index) => index + 1);
      const orderSelect = h('select', { 'aria-label': T('filterOrderAria', { edge: edgeLabel }), 'data-field': orderKey, class: errs[orderKey] ? 'invalid' : '', onchange: (event) => {
        const value = Number(event.target.value);
        if (!filterOrderValid(family, value)) return;
        r[`${edge}_order`] = value; delete A.inputErrors[orderKey];
        refreshEditorStructure();
      } }, orders.map((value) => h('option', { value, selected: value === order, text: `${filterShort(family, value)} · ${value * 6} ${T('slopeUnit')}` })));
      controls.appendChild(h('div', { class: 'crossover-edge' }, h('span', { class: 'field-label', text: edgeLabel }), h('div', { class: 'filter-pair' },
        h('label', {}, T('filterTypeLabel'), typeSelect), h('label', {}, T('orderFieldLabel'), orderSelect)),
      h('p', { class: 'field-error', 'data-err-for': typeKey, hidden: !errs[typeKey], text: errs[typeKey] || '' }), h('p', { class: 'field-error', 'data-err-for': orderKey, hidden: !errs[orderKey], text: errs[orderKey] || '' })));
    }
    return controls;
  }
  function eqEditor(o, n, errs) {
    const wrap = h('div', { class: 'eq-editor' });
    const eq = Array.isArray(o.eq) ? o.eq : [];
    wrap.appendChild(h('p', { class: 'hint eq-hint', text: T('eqHint') }));
    if (!eq.length) wrap.appendChild(h('p', { class: 'eq-empty', text: T('eqEmpty') }));
    eq.forEach((band, index) => {
      const prefix = `eq-${n}-${index}`;
      const toggle = h('input', { type: 'checkbox', checked: Boolean(band.enabled), 'aria-label': T('eqEnableAria', { n: index + 1 }), onchange: (event) => {
        band.enabled = event.target.checked; card.classList.toggle('off', !band.enabled); renderGraph(); renderEqSettingsGraph(); refreshSectionCards(); updateFooter();
      } });
      const typeSelect = h('select', { 'aria-label': T('eqTypeAria', { n: index + 1 }), 'data-field': `${prefix}-type`, class: errs[`${prefix}-type`] ? 'invalid' : '', onchange: (event) => {
        if (!EQ_TYPES.includes(event.target.value)) return;
        band.type = event.target.value; renderGraph(); renderEqSettingsGraph(); refreshSectionCards(); refreshInvalidMarks(); renderCanvas();
      } }, EQ_TYPES.map((value) => h('option', { value, selected: band.type === value, text: T(value === 'peaking' ? 'eqPeaking' : value === 'lowshelf' ? 'eqLowshelf' : 'eqHighshelf') })));
      const numberField = (key, labelKey, step) => {
        const field = `${prefix}-${key}`;
        const input = h('input', { type: 'number', inputmode: 'decimal', step, value: Number.isFinite(band[key]) ? band[key] : '', 'data-field': field, class: errs[field] ? 'invalid' : '', oninput: (event) => {
          const value = parseNum(event.target.value);
          if (Number.isFinite(value)) { band[key] = value; delete A.inputErrors[field]; } else A.inputErrors[field] = T('v.numberInvalid');
          renderGraph(); renderEqSettingsGraph(); refreshSectionCards(); updateFooter(); refreshInvalidMarks();
        } });
        return h('label', {}, h('span', { text: T(labelKey) }), input);
      };
      const remove = h('button', { type: 'button', class: 'eq-remove', 'aria-label': T('removeEq', { n: index + 1 }), title: T('removeEq', { n: index + 1 }), text: '×', onclick: async () => {
        const summary = `${fmtHz(band.freq_hz)} · ${fmtGain(band.gain_db)} · Q ${fmtNum(band.q, 2)}`;
        if (!(await askConfirm(T('removeEqTitle'), T('removeEqBody', { n: index + 1, name: outputName(o), summary }), T('removeEqConfirm'), T('cancel'), true))) return;
        const current = eq.indexOf(band);
        if (current < 0) return;
        eq.splice(current, 1);
        for (const key of Object.keys(A.inputErrors)) if (key.startsWith(`eq-${n}-`)) delete A.inputErrors[key];
        refreshEditorStructure();
      } });
      const card = h('div', { class: `eq-band${band.enabled ? '' : ' off'}`, 'data-eq-index': String(index) },
        h('div', { class: 'eq-band-head' }, h('label', { class: 'eq-toggle', title: T('eqEnableAria', { n: index + 1 }) }, toggle, h('strong', { text: T('eqBandTitle', { n: index + 1 }) })), h('label', { class: 'eq-type' }, h('span', { text: T('eqTypeAria', { n: index + 1 }) }), typeSelect), remove),
        h('div', { class: 'eq-numbers' }, numberField('freq_hz', 'eqFrequency', 1), numberField('gain_db', 'eqGain', 0.1), numberField('q', 'eqQ', 0.01)),
        h('p', { class: 'field-error', 'data-err-for': `${prefix}-type`, hidden: !errs[`${prefix}-type`], text: errs[`${prefix}-type`] || '' }),
        h('p', { class: 'field-error', 'data-err-for': `${prefix}-freq_hz`, hidden: !errs[`${prefix}-freq_hz`], text: errs[`${prefix}-freq_hz`] || '' }),
        h('p', { class: 'field-error', 'data-err-for': `${prefix}-gain_db`, hidden: !errs[`${prefix}-gain_db`], text: errs[`${prefix}-gain_db`] || '' }),
        h('p', { class: 'field-error', 'data-err-for': `${prefix}-q`, hidden: !errs[`${prefix}-q`], text: errs[`${prefix}-q`] || '' }));
      wrap.appendChild(card);
    });
    const add = h('button', { type: 'button', class: 'btn btn-secondary btn-small eq-add', disabled: eq.length >= MAX_EQ_BANDS, text: T('addEq'), onclick: () => {
      if (!Array.isArray(o.eq)) o.eq = [];
      if (o.eq.length >= MAX_EQ_BANDS) return;
      o.eq.push({ enabled: true, type: 'peaking', freq_hz: 1000, gain_db: 0, q: 1 });
      refreshEditorStructure();
      const scope = A.settingsSection === 'eq' && $('section-dialog').open ? $('section-body') : $('inspector');
      const buttons = scope.querySelectorAll('.eq-band input, .eq-band select, .eq-add');
      const last = buttons[buttons.length - 1]; if (last && last.focus) last.focus();
    } });
    wrap.appendChild(h('div', { class: 'eq-toolbar' }, add, h('span', { class: 'eq-count', text: `${eq.length} / ${MAX_EQ_BANDS}` })));
    if (errs[`eq-${n}-limit`]) wrap.appendChild(h('p', { class: 'field-error', 'data-err-for': `eq-${n}-limit`, text: errs[`eq-${n}-limit`] }));
    return wrap;
  }
  function compressorEditor(o, n, errs) {
    const stored = o.compressor && typeof o.compressor === 'object' ? o.compressor : null;
    const enabled = Boolean(stored && stored.enabled);
    const c = stored || Object.assign({ enabled: false }, DEFAULT_COMPRESSOR);
    const wrap = h('div', { class: 'compressor-editor settings-editor' });
    const toggle = h('input', { type: 'checkbox', checked: enabled, onchange: (event) => {
      const next = stored || Object.assign({ enabled: false }, DEFAULT_COMPRESSOR);
      for (const key of Object.keys(DEFAULT_COMPRESSOR)) if (!Number.isFinite(next[key])) next[key] = DEFAULT_COMPRESSOR[key];
      next.enabled = event.target.checked; o.compressor = next;
      for (const key of Object.keys(A.inputErrors)) if (key.startsWith(`comp-${n}-`)) delete A.inputErrors[key];
      refreshEditorStructure();
    } });
    wrap.appendChild(h('div', { class: 'settings-toolbar' },
      h('label', { class: 'compressor-switch' }, toggle, h('span', { text: T('compressorEnabled') })),
      h('span', { class: `settings-status ${enabled ? 'is-on' : ''}`, text: enabled ? T('onShort') : T('off') })));
    if (!enabled) wrap.appendChild(h('p', { class: 'compressor-off', text: T('compressorOff') }));
    const graph = S('svg', { id: 'compressor-settings-graph', class: 'setting-graph compressor-settings-graph', viewBox: '0 0 600 242', role: 'img', 'aria-label': T('compressorGraphLabel') });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, graph,
      h('div', { class: 'setting-graph-key' }, h('span', {}, h('i', { class: 'graph-key-line reference' }), T('compressorUnity')), h('span', {}, h('i', { class: 'graph-key-line curve' }), T('compressorCurve')))));
    const grid = h('div', { class: 'compressor-grid' });
    const fields = [
      ['threshold_db', 'compressorThreshold', 'dB', 1, -60, 0],
      ['ratio', 'compressorRatio', ':1', 0.1, 1, 20],
      ['attack_ms', 'compressorAttack', 'ms', 0.1, 0.1, 1000],
      ['release_ms', 'compressorRelease', 'ms', 1, 1, 5000],
      ['makeup_gain_db', 'compressorMakeup', 'dB', 0.1, -24, 24],
    ];
    for (const [key, labelKey, unit, step, min, max] of fields) {
      const field = `comp-${n}-${key}`; const id = `comp-${n}-${key}`;
      const input = h('input', { id, type: 'number', inputmode: 'decimal', min, max, step, value: c[key], disabled: !enabled, 'data-field': field, class: errs[field] ? 'invalid' : '', oninput: (event) => {
        const value = parseNum(event.target.value);
        if (Number.isFinite(value)) { o.compressor[key] = value; delete A.inputErrors[field]; } else A.inputErrors[field] = T('v.numberInvalid');
        renderCompressorGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks();
      } });
      grid.appendChild(h('div', { class: 'comp-field' }, h('label', { for: id, text: T(labelKey) }), h('div', { class: 'input-with-unit' }, input, h('span', { text: unit })), h('p', { class: 'field-error', 'data-err-for': field, hidden: !errs[field], text: errs[field] || '' })));
    }
    wrap.appendChild(grid);
    wrap.appendChild(h('p', { class: 'hint compressor-note', text: T('compressorSettingsHint') }));
    renderCompressorGraph();
    return wrap;
  }
  // ------------------------- instrument-style graphs --------------------------
  // Every graph below is a calculated preview of the draft's parameters. None
  // is a microphone measurement or a live level meter.
  function drawLogResponse(svg, label, topDb, bottomDb, ticks, curveFn) {
    clear(svg);
    const W = 600, H = 226, L = 48, R = 18, T0 = 16, B = 32;
    const xForFreq = (f) => L + Math.log10(Math.max(20, Math.min(20000, f)) / 20) / 3 * (W - L - R);
    const yForDb = (db) => T0 + (topDb - Math.max(bottomDb, Math.min(topDb, db))) / (topDb - bottomDb) * (H - T0 - B);
    svg.appendChild(S('title', { text: label }));
    for (const db of ticks) {
      const y = yForDb(db);
      svg.appendChild(S('line', { x1: L, y1: y, x2: W - R, y2: y, class: `grid-line${db === 0 ? ' zero-line' : ''}` }));
      svg.appendChild(S('text', { x: L - 9, y: y + 3.5, 'text-anchor': 'end', class: 'axis-label', text: `${fmtNum(db, 0)} ${T('unitDb')}` }));
    }
    for (const f of [100, 1000, 10000]) {
      const x = xForFreq(f);
      svg.appendChild(S('line', { x1: x, y1: T0, x2: x, y2: H - B, class: 'grid-line' }));
      svg.appendChild(S('text', { x, y: H - 11, 'text-anchor': 'middle', class: 'axis-label', text: f >= 1000 ? `${f / 1000} ${T('unitKhz')}` : `${f} ${T('unitHz')}` }));
    }
    const points = []; const samples = 241;
    for (let i = 0; i < samples; i += 1) {
      const f = 20 * Math.pow(1000, i / (samples - 1));
      const db = curveFn(f);
      if (!Number.isFinite(db)) continue;
      points.push(`${points.length ? 'L' : 'M'}${xForFreq(f).toFixed(2)},${yForDb(db).toFixed(2)}`);
    }
    if (points.length) svg.appendChild(S('path', { d: points.join(' '), class: 'setting-curve' }));
    return { xForFreq, yForDb, left: L, right: W - R, top: T0, bottom: H - B };
  }
  function renderRangeSettingsGraph() {
    const svg = $('range-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    const r = o.range || { kind: 'full' };
    drawLogResponse(svg, T('rangeGraphLabel', { n: o.output }), 12, -48, [12, 0, -12, -24, -36, -48], (f) => filterResponseDb(r, f));
  }
  function renderEqSettingsGraph() {
    const svg = $('eq-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    const bands = Array.isArray(o.eq) ? o.eq : [];
    const geom = drawLogResponse(svg, T('eqSettingsGraphLabel', { n: o.output }), 24, -24, [24, 12, 0, -12, -24], (f) => bands.reduce((sum, band) => sum + (band.enabled ? bandResponseDb(band, f) : 0), 0));
    svg.classList.toggle('is-off', !bands.some((band) => band.enabled));
    const layer = S('g', { class: 'eq-settings-handles' });
    bands.forEach((band, index) => {
      if (!band.enabled || !Number.isFinite(Number(band.freq_hz)) || !Number.isFinite(Number(band.gain_db))) return;
      const freq = Math.min(20000, Math.max(20, Number(band.freq_hz)));
      const x = geom.xForFreq(freq), y = geom.yForDb(Number(band.gain_db));
      const label = T('eqHandle', { n: index + 1, freq: fmtNum(freq, 0), gain: fmtNum(Number(band.gain_db), 1) });
      const point = S('g', { class: `eq-settings-point${A.eqDragging === index ? ' dragging' : ''}`, 'data-eq-index': index, role: 'img', 'aria-label': label });
      point.appendChild(S('circle', { class: 'eq-settings-point-hit', cx: x, cy: y, r: 25 }));
      point.appendChild(S('circle', { class: 'eq-settings-point-ring', cx: x, cy: y, r: 12 }));
      point.appendChild(S('text', { class: 'eq-settings-point-num', x, y: y + 4, 'text-anchor': 'middle', text: String(index + 1) }));
      point.appendChild(S('title', { text: label }));
      point.addEventListener('pointerdown', (event) => beginEqDrag(event, o, index, svg));
      layer.appendChild(point);
    });
    svg.appendChild(layer);
  }
  function renderCompressorGraph() {
    const svg = $('compressor-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    clear(svg); svg.classList.toggle('is-off', !(o.compressor && o.compressor.enabled));
    svg.appendChild(S('title', { text: T('compressorGraphLabel') }));
    // Extra room above and below the plot keeps both axis captions clear of the ticks.
    const W = 600, H = 242, L = 48, R = 18, T0 = 34, B = 46, top = 24, bottom = -60;
    const xFor = (input) => L + (Math.max(-60, Math.min(0, input)) + 60) / 60 * (W - L - R);
    const yFor = (output) => T0 + (top - Math.max(bottom, Math.min(top, output))) / (top - bottom) * (H - T0 - B);
    const c = o.compressor || DEFAULT_COMPRESSOR;
    const threshold = Number.isFinite(c.threshold_db) ? Math.max(-60, Math.min(0, c.threshold_db)) : DEFAULT_COMPRESSOR.threshold_db;
    const ratio = Number.isFinite(c.ratio) ? Math.max(1, c.ratio) : DEFAULT_COMPRESSOR.ratio;
    const makeup = Number.isFinite(c.makeup_gain_db) ? c.makeup_gain_db : DEFAULT_COMPRESSOR.makeup_gain_db;
    svg.appendChild(S('rect', { class: 'compressor-zone', x: xFor(threshold), y: T0, width: W - R - xFor(threshold), height: H - T0 - B, rx: 2 }));
    for (const db of [24, 12, 0, -12, -24, -36, -48, -60]) {
      const y = yFor(db);
      svg.appendChild(S('line', { x1: L, y1: y, x2: W - R, y2: y, class: `grid-line${db === 0 ? ' zero-line' : ''}` }));
      svg.appendChild(S('text', { x: L - 9, y: y + 3.5, 'text-anchor': 'end', class: 'axis-label', text: fmtNum(db, 0) }));
    }
    for (const input of [-60, -48, -36, -24, -12, 0]) {
      const x = xFor(input);
      svg.appendChild(S('line', { x1: x, y1: T0, x2: x, y2: H - B, class: 'grid-line' }));
      svg.appendChild(S('text', { x, y: H - 14, 'text-anchor': 'middle', class: 'axis-label', text: fmtNum(input, 0) }));
    }
    svg.appendChild(S('text', { x: W - R, y: H - 2, 'text-anchor': 'end', class: 'axis-caption', text: T('compressorInputAxis') }));
    svg.appendChild(S('text', { x: 8, y: 13, class: 'axis-caption', text: T('compressorOutputAxis') }));
    svg.appendChild(S('path', { d: `M${xFor(-60)},${yFor(-60)} L${xFor(0)},${yFor(0)}`, class: 'compressor-unity' }));
    const points = [];
    for (let input = -60; input <= 0; input += 1) {
      const output = makeup + (input <= threshold ? input : threshold + (input - threshold) / ratio);
      points.push(`${points.length ? 'L' : 'M'}${xFor(input).toFixed(2)},${yFor(output).toFixed(2)}`);
    }
    svg.appendChild(S('path', { d: points.join(' '), class: 'setting-curve' }));
    const tx = xFor(threshold);
    svg.appendChild(S('line', { x1: tx, y1: T0, x2: tx, y2: H - B, class: 'compressor-threshold' }));
    const nearRight = tx > W - R - 150;
    svg.appendChild(S('text', { x: nearRight ? tx - 7 : tx + 7, y: T0 + 15, 'text-anchor': nearRight ? 'end' : 'start', class: 'compressor-threshold-label', text: T('compressorThresholdMark', { value: fmtNum(threshold, 1) }) }));
    const sampleInput = Math.min(-6, threshold);
    const sampleOutput = makeup + (sampleInput <= threshold ? sampleInput : threshold + (sampleInput - threshold) / ratio);
    svg.appendChild(S('circle', { class: 'compressor-point', cx: xFor(sampleInput), cy: yFor(sampleOutput), r: 4.5 }));
  }
  function renderGainSettingsGraph() {
    const svg = $('gain-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    clear(svg);
    const value = Number.isFinite(Number(o.gain_db)) ? Number(o.gain_db) : 0;
    const cx = 300, cy = 158, radius = 108, start = 200, end = -20;
    const angFor = (db) => start + (end - start) * (Math.max(-24, Math.min(6, db)) + 24) / 30;
    const point = (angle, r) => { const rad = angle * Math.PI / 180; return [cx + r * Math.cos(rad), cy - r * Math.sin(rad)]; };
    const polyline = (toAngle, r, count) => {
      const parts = [];
      for (let i = 0; i <= count; i += 1) { const p = point(start + (toAngle - start) * i / count, r); parts.push(`${i ? 'L' : 'M'}${p[0].toFixed(2)},${p[1].toFixed(2)}`); }
      return parts.join(' ');
    };
    svg.appendChild(S('path', { d: polyline(end, radius, 56), class: 'gain-gauge-track' }));
    const angle = angFor(value);
    svg.appendChild(S('path', { d: polyline(angle, radius, 30), class: 'gain-gauge-active' }));
    for (const tick of [-24, -18, -12, -6, 0, 6]) {
      const a = angFor(tick), inner = point(a, radius + 10), outer = point(a, radius + 16), labelPos = point(a, radius + 31);
      svg.appendChild(S('line', { x1: inner[0], y1: inner[1], x2: outer[0], y2: outer[1], class: 'gain-gauge-tick' }));
      svg.appendChild(S('text', { x: labelPos[0], y: labelPos[1] + 3.5, 'text-anchor': 'middle', class: 'axis-label', text: tick > 0 ? `+${tick}` : fmtNum(tick, 0) }));
    }
    const knob = point(angle, radius);
    svg.appendChild(S('circle', { class: 'gain-gauge-knob-halo', cx: knob[0], cy: knob[1], r: 11 }));
    svg.appendChild(S('circle', { class: 'gain-gauge-knob', cx: knob[0], cy: knob[1], r: 5.5 }));
    const number = Number.isFinite(Number(o.gain_db)) ? `${value > 0 ? '+' : ''}${fmtNum(value, 1)}` : '—';
    svg.appendChild(S('text', { x: cx, y: cy - 15, 'text-anchor': 'middle', class: 'gauge-value', text: number }));
    svg.appendChild(S('text', { x: cx, y: cy + 9, 'text-anchor': 'middle', class: 'gauge-unit', text: T('unitDb') }));
    svg.appendChild(S('text', { x: cx, y: cy + 31, 'text-anchor': 'middle', class: 'gauge-caption', text: T('gainReadoutLabel') }));
  }
  function renderDelaySettingsGraph() {
    const svg = $('delay-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    clear(svg);
    const W = 600, H = 226, L = 108, R = 38, topRow = 74, bottomRow = 142, axisY = 187;
    const delay = Number.isFinite(Number(o.delay_ms)) ? Math.max(0, Math.min(20, Number(o.delay_ms))) : 0;
    const xFor = (ms) => L + ms / 20 * (W - L - R);
    const clip = S('clipPath', { id: 'delay-trace-clip' }); clip.appendChild(S('rect', { x: L, y: 24, width: W - L - R, height: 151 }));
    const defs = S('defs'); defs.appendChild(clip); svg.appendChild(defs);
    for (const ms of [0, 5, 10, 15, 20]) {
      const x = xFor(ms);
      svg.appendChild(S('line', { x1: x, y1: 30, x2: x, y2: axisY, class: 'grid-line' }));
      svg.appendChild(S('text', { x, y: axisY + 19, 'text-anchor': 'middle', class: 'axis-label', text: String(ms) }));
    }
    svg.appendChild(S('text', { x: W - R + 17, y: axisY + 19, 'text-anchor': 'start', class: 'axis-label', text: T('unitMs') }));
    const nowX = xFor(delay); const nowLabelRight = nowX > L + 120;
    svg.appendChild(S('line', { x1: nowX, y1: 29, x2: nowX, y2: axisY, class: 'delay-now' }));
    svg.appendChild(S('text', { x: nowLabelRight ? nowX - 8 : nowX + 10, y: 22, 'text-anchor': nowLabelRight ? 'end' : 'start', class: 'delay-now-label', text: T('delayGraphNow', { ms: fmtNum(delay, 2) }) }));
    for (const row of [{ y: topRow, key: 'delayGraphInput', kind: 'input', x: xFor(0) }, { y: bottomRow, key: 'delayGraphOutput', kind: 'output', x: xFor(delay) }]) {
      svg.appendChild(S('line', { x1: L, y1: row.y, x2: W - R, y2: row.y, class: 'delay-baseline' }));
      svg.appendChild(S('text', { x: L - 14, y: row.y - 12, 'text-anchor': 'end', class: `delay-row-label ${row.kind}`, text: T(row.key) }));
      const trace = S('g', { 'clip-path': 'url(#delay-trace-clip)' });
      const parts = [];
      for (let t = -30; t <= 30; t += 1) {
        const y = row.y - 31 * Math.exp(-(t * t) / 62) * Math.cos(t * Math.PI / 8);
        parts.push(`${t === -30 ? 'M' : 'L'}${(row.x + t * 0.92).toFixed(2)},${y.toFixed(2)}`);
      }
      trace.appendChild(S('path', { d: parts.join(' '), class: `delay-pulse ${row.kind}` }));
      if (row.kind === 'output') trace.appendChild(S('line', { x1: row.x, y1: row.y - 35, x2: row.x, y2: row.y + 23, class: 'delay-pulse-marker' }));
      svg.appendChild(trace);
    }
    svg.appendChild(S('line', { x1: L, y1: axisY, x2: W - R, y2: axisY, class: 'delay-axis' }));
  }
  function renderPolarityGraph() {
    const svg = $('polarity-settings-graph'); const o = outputOf(A.selected);
    if (!svg || !o) return;
    clear(svg);
    const W = 600, H = 190, left = 36, right = W - 28;
    for (const row of [{ y: 65, inverted: false, label: T('polarityNormal'), deg: '0°' }, { y: 145, inverted: true, label: T('polarityInverted'), deg: '180°' }]) {
      const active = Boolean(o.inverted) === row.inverted;
      const group = S('g', { class: `polarity-trace ${active ? 'active' : 'inactive'}` });
      group.appendChild(S('line', { x1: left, y1: row.y, x2: right, y2: row.y, class: 'polarity-baseline' }));
      const parts = [];
      for (let i = 0; i <= 180; i += 1) {
        const x = left + (right - left) * i / 180;
        const y = row.y - 28 * Math.sin(i / 180 * Math.PI * 4) * (row.inverted ? -1 : 1);
        parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`);
      }
      group.appendChild(S('path', { d: parts.join(' '), class: 'polarity-wave' }));
      group.appendChild(S('text', { x: left, y: row.y - 35, class: 'polarity-row-label', text: row.label }));
      group.appendChild(S('text', { x: right, y: row.y - 35, 'text-anchor': 'end', class: 'polarity-degree', text: row.deg }));
      svg.appendChild(group);
    }
  }
  // ---------------------- settings sections and dialogs -----------------------
  function sectionInfo(section) {
    const table = {
      range: { labelKey: 'sectionRange', descKey: 'sectionRangeDesc' },
      eq: { labelKey: 'sectionEq', descKey: 'sectionEqDesc' },
      compressor: { labelKey: 'sectionComp', descKey: 'sectionCompDesc' },
      gain: { labelKey: 'sectionGain', descKey: 'sectionGainDesc' },
      delay: { labelKey: 'sectionDelay', descKey: 'sectionDelayDesc' },
      polarity: { labelKey: 'sectionPolarity', descKey: 'sectionPolarityDesc' },
    };
    const entry = table[section];
    return entry ? { section, label: T(entry.labelKey), description: T(entry.descKey) } : null;
  }
  function sectionIcons() {
    const icons = {
      range: ['M2.5 17h4l3.5-11 4.5 15 3.5-11h3.5'],
      eq: ['M6 4v16M12 4v16M18 4v16', 'circle:6,9,2', 'circle:12,15,2', 'circle:18,7,2'],
      compressor: ['M4 5v15h16', 'M4 19l6.5-6.5 4-1.6 5.5-2.4'],
      gain: ['M4 16a8 8 0 0 1 16 0', 'M12 16l5.2-5.5', 'circle:12,16,1.6'],
      delay: ['circle:12,12,8.5', 'M12 7v5.3l3.6 2.2'],
      polarity: ['M2.5 12c2.4-6.2 4.8 6.2 7.2 0s4.8 6.2 7.2 0 4.4 6.2 4.6 0'],
    };
    return icons;
  }
  function sectionIcon(section) {
    const svg = S('svg', { viewBox: '0 0 24 24', class: `section-icon-svg section-icon-${section}`, 'aria-hidden': 'true', focusable: 'false' });
    for (const part of (sectionIcons()[section] || [])) {
      if (part.startsWith('circle:')) {
        const [cx, cy, r] = part.slice(7).split(',').map(Number);
        svg.appendChild(S('circle', { cx, cy, r, class: 'section-icon-knob' }));
      } else svg.appendChild(S('path', { d: part, class: 'section-icon-stroke' }));
    }
    return svg;
  }
  function sectionSummary(section, o) {
    if (section === 'range') return rangeShort(o);
    if (section === 'eq') {
      const bands = Array.isArray(o.eq) ? o.eq : [];
      if (!bands.length) return T('eqNoBands');
      return `${T('eqEnabledCount', { count: bands.filter((band) => band.enabled).length })} · ${T('eqBandCount', { count: bands.length })}`;
    }
    if (section === 'compressor') {
      const c = o.compressor;
      return c && c.enabled ? T('compSummaryOn', { threshold: fmtNum(c.threshold_db, 1), ratio: fmtNum(c.ratio, 2) }) : T('compSummaryOff');
    }
    if (section === 'gain') return fmtGain(o.gain_db);
    if (section === 'delay') return `${fmtDelay(o.delay_ms)} · ${T('delayDistance', { cm: fmtNum(Number(o.delay_ms) * 34.3, 1) })}`;
    if (section === 'polarity') return o.inverted ? T('polarityInverted') : T('polarityNormal');
    return '';
  }
  function sectionHasErrors(section, n, errs) {
    return Object.keys(errs).some((key) => {
      if (section === 'range') return [`range-${n}`, `low-${n}`, `high-${n}`, `filtertype-low-${n}`, `filterorder-low-${n}`, `filtertype-high-${n}`, `filterorder-high-${n}`].includes(key);
      if (section === 'eq') return key.startsWith(`eq-${n}-`);
      if (section === 'compressor') return key.startsWith(`comp-${n}-`);
      if (section === 'gain') return key === `gain-${n}`;
      if (section === 'delay') return key === `delay-${n}`;
      return false;
    });
  }
  // One consistent state for every overview card. A disabled output applies
  // none of them. Full range passes the signal without a filter; other valid
  // range kinds are active only when they filter. EQ needs an enabled band,
  // compressor an enabled processor, gain and delay a non-neutral value, and
  // polarity names its actual state.
  function sectionPowerState(section, o) {
    if (!o.enabled) return { active: false, label: T('sectionStateOutputOff') };
    if (A.runtime && A.runtime.connected) {
      const bypassNodes = (Array.isArray(A.runtime.bypass_nodes) ? A.runtime.bypass_nodes : []).filter((node) => Number(node.output) === Number(o.output) && node.section === section);
      const bypassedCount = bypassNodes.filter((node) => node.bypassed).length;
      if (bypassedCount) return { active: false, bypass: true, label: T('bypassCard', { count: bypassedCount, total: bypassNodes.length }) };
    }
    if (section === 'polarity') {
      const active = Boolean(o.inverted);
      return { active, label: T(active ? 'polarityInverted' : 'polarityNormal') };
    }
    if (section === 'range') {
      const kind = o.range && o.range.kind;
      if (kind === 'full') return { active: false, label: T('rangeFull') };
      const active = RANGE_FILTER_KINDS.includes(kind);
      return { active, label: T(active ? 'sectionStateOn' : 'sectionStateOff') };
    }
    let active = false;
    if (section === 'eq') active = (Array.isArray(o.eq) ? o.eq : []).some((band) => band && band.enabled);
    else if (section === 'compressor') active = Boolean(o.compressor && o.compressor.enabled);
    else if (section === 'gain') { const gain = Number(o.gain_db); active = Number.isFinite(gain) && gain !== 0; }
    else if (section === 'delay') { const delay = Number(o.delay_ms); active = Number.isFinite(delay) && delay > 0; }
    return { active, label: T(active ? 'sectionStateOn' : 'sectionStateOff') };
  }
  function sectionStateBadge(state) {
    return h('span', { class: `setting-card-state${state.active ? ' is-on' : ''}${state.bypass ? ' is-bypassed' : ''}`, text: state.label });
  }
  function overviewCards(o, n, errs) {
    const cards = [];
    for (const section of ['range', 'eq', 'compressor', 'gain', 'delay', 'polarity']) {
      const info = sectionInfo(section); const summary = sectionSummary(section, o); const invalid = sectionHasErrors(section, n, errs);
      const state = sectionPowerState(section, o);
      cards.push(h('button', { type: 'button', class: `setting-card${invalid ? ' is-invalid' : ''}${state.bypass ? ' is-bypassed' : ''}`, 'data-section': section, 'aria-label': T('openSection', { section: info.label, summary, state: state.label }), onclick: () => openSettingsSection(section) },
        h('span', { class: 'setting-card-icon', 'aria-hidden': 'true' }, sectionIcon(section)),
        h('span', { class: 'setting-card-copy' }, h('strong', { text: info.label }), h('span', { class: 'setting-card-summary', text: summary })),
        sectionStateBadge(state),
        invalid ? h('span', { class: 'setting-card-alert', title: T('hasErrors'), 'aria-hidden': 'true', text: '!' }) : null,
        h('span', { class: 'setting-card-chevron', 'aria-hidden': 'true', text: '›' })));
    }
    return cards;
  }
  function refreshSectionCards() {
    const o = outputOf(A.selected); const inspector = $('inspector');
    if (!o || !inspector || !A.draft) return;
    const errs = computeErrors();
    for (const card of inspector.querySelectorAll('.setting-card')) {
      const section = card.getAttribute('data-section'); const info = sectionInfo(section); if (!info) continue;
      const summary = sectionSummary(section, o); const invalid = sectionHasErrors(section, o.output, errs);
      const state = sectionPowerState(section, o);
      const summaryNode = card.querySelector('.setting-card-summary'); if (summaryNode) summaryNode.textContent = summary;
      const stateNode = card.querySelector('.setting-card-state');
      if (stateNode) { stateNode.classList.toggle('is-on', state.active); stateNode.classList.toggle('is-bypassed', Boolean(state.bypass)); stateNode.textContent = state.label; }
      card.classList.toggle('is-invalid', invalid); card.classList.toggle('is-bypassed', Boolean(state.bypass)); card.setAttribute('aria-label', T('openSection', { section: info.label, summary, state: state.label }));
      const alert = card.querySelector('.setting-card-alert'); if (alert) alert.hidden = !invalid;
    }
  }
  function refreshEditorStructure() {
    renderInspector();
    if (A.settingsSection) renderSettingsDialog();
    renderCanvas();
  }
  function openSettingsSection(section) {
    if (!sectionInfo(section) || !A.draft) return;
    const dialog = $('section-dialog');
    if (!dialog.open) {
      const source = outputOf(A.selected);
      if (source) A.sectionSnapshot = { output: source.output, state: clone(source), errors: clone(A.inputErrors) };
    }
    A.settingsSection = section;
    renderSettingsDialog();
    const close = dialog.querySelector('[data-close-dialog="section-dialog"]'); if (close) close.setAttribute('aria-label', T('close'));
    if (!dialog.open) dialog.showModal();
  }
  function commitSettingsSection() {
    A.sectionSnapshot = null;
    closeDialog('section-dialog');
    toast(T('sectionApplied'), 'success');
  }
  function rangeSettingsEditor(o, n, errs) {
    const wrap = h('div', { class: 'settings-editor range-settings' });
    const svg = S('svg', { id: 'range-settings-graph', class: 'setting-graph', viewBox: '0 0 600 226', role: 'img', 'aria-label': T('rangeGraphLabel', { n }) });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, svg));
    wrap.appendChild(h('p', { class: 'hint setting-graph-hint', text: T('rangeGraphHint') }));
    const rangeSelect = h('select', { id: 'output-range', 'data-field': `range-${n}`, 'aria-label': T('rangeLabel'), onchange: (event) => {
      const kind = event.target.value; if (!RANGE_KINDS.includes(kind)) return;
      const next = rangeAfterKind(o.range, kind); if (!next) return;
      o.range = next; delete A.inputErrors[`low-${n}`]; delete A.inputErrors[`high-${n}`]; refreshEditorStructure();
    } }, RANGE_KINDS.map((kind) => h('option', { value: kind, selected: o.range.kind === kind, text: T(kind === 'full' ? 'rangeFull' : kind === 'lowpass' ? 'rangeLowpass' : kind === 'highpass' ? 'rangeHighpass' : 'rangeBandpass') })));
    wrap.appendChild(h('div', { class: 'field' }, h('label', { for: 'output-range', text: T('rangeLabel') }), rangeSelect, h('p', { class: 'field-error', 'data-err-for': `range-${n}`, hidden: !errs[`range-${n}`], text: errs[`range-${n}`] || '' })));
    const r = o.range || {};
    function cutoffInput(key, labelKey, value) {
      const keyName = `${key}-${n}`; const id = `${key}-cutoff`;
      const input = h('input', { id, type: 'number', inputmode: 'decimal', min: 20, max: 20000, step: 1, value: Number.isFinite(value) ? value : '', 'data-field': keyName, class: errs[keyName] ? 'invalid' : '', 'aria-label': T(labelKey), oninput: (event) => {
        const v = parseNum(event.target.value);
        if (Number.isFinite(v)) { if (key === 'low') o.range.low_hz = v; else o.range.high_hz = v; delete A.inputErrors[keyName]; } else A.inputErrors[keyName] = T('v.numberInvalid');
        renderRangeSettingsGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks(); updateFooter();
      } });
      return h('div', { class: 'field cutoff-field' }, h('label', { for: id, text: T(labelKey) }), h('div', { class: 'input-with-unit' }, input, h('span', { text: T('unitHz') })), h('p', { class: 'field-error', 'data-err-for': keyName, hidden: !errs[keyName], text: errs[keyName] || '' }));
    }
    if (r.kind === 'lowpass' || r.kind === 'bandpass' || r.kind === 'highpass') {
      const controls = h('div', { class: `range-controls${r.kind === 'bandpass' ? '' : ' single'}` });
      if (r.kind === 'highpass' || r.kind === 'bandpass') controls.appendChild(cutoffInput('low', 'rangeLowLabel', r.low_hz));
      if (r.kind === 'lowpass' || r.kind === 'bandpass') controls.appendChild(cutoffInput('high', 'rangeHighLabel', r.high_hz));
      wrap.appendChild(controls);
    }
    if (r.kind !== 'full') {
      wrap.appendChild(h('div', { class: 'settings-subhead' }, h('h3', { text: T('crossoverLabel') }), h('p', { class: 'hint', text: T('crossoverHint') })));
      wrap.appendChild(crossoverEditor(o, n, errs));
    }
    renderRangeSettingsGraph();
    return wrap;
  }
  function eqSettingsEditor(o, n, errs) {
    const wrap = h('div', { class: 'settings-editor eq-settings' });
    const svg = S('svg', { id: 'eq-settings-graph', class: 'setting-graph', viewBox: '0 0 600 226', role: 'img', 'aria-label': T('eqSettingsGraphLabel', { n }) });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, svg));
    wrap.appendChild(h('p', { class: 'hint setting-graph-hint', text: T('eqSettingsHint') }));
    wrap.appendChild(eqEditor(o, n, errs));
    renderEqSettingsGraph();
    return wrap;
  }
  function gainSettingsEditor(o, n, errs) {
    const wrap = h('div', { class: 'settings-editor gain-settings' });
    const svg = S('svg', { id: 'gain-settings-graph', class: 'setting-graph gain-settings-graph', viewBox: '0 0 600 226', role: 'img', 'aria-label': T('gainReadoutLabel') });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, svg));
    const gainNumber = h('input', { id: 'gain-number', type: 'number', inputmode: 'decimal', min: -24, max: 6, step: 0.1, value: o.gain_db, 'data-field': `gain-${n}`, class: errs[`gain-${n}`] ? 'invalid' : '', oninput: (event) => {
      const v = parseNum(event.target.value);
      if (Number.isFinite(v)) { o.gain_db = v; delete A.inputErrors[`gain-${n}`]; $('gain-slider').value = String(Math.min(6, Math.max(-24, v))); } else A.inputErrors[`gain-${n}`] = T('v.numberInvalid');
      renderGainSettingsGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks(); updateFooter();
    } });
    const gainSlider = h('input', { id: 'gain-slider', type: 'range', min: -24, max: 6, step: 0.1, value: Math.min(6, Math.max(-24, Number(o.gain_db) || 0)), 'aria-label': `${T('gainLabel')}, ${T('unitDb')}`, oninput: (event) => {
      const v = Number(event.target.value); o.gain_db = v; delete A.inputErrors[`gain-${n}`]; gainNumber.value = String(v);
      renderGainSettingsGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks(); updateFooter();
    } });
    wrap.appendChild(h('div', { class: 'field settings-control-panel' },
      h('label', { for: 'gain-number', class: 'control-label', text: T('gainLabel') }),
      h('div', { class: 'input-with-unit gain-number-wrap' }, gainNumber, h('span', { text: T('unitDb') })),
      h('div', { class: 'slider-with-ends' }, h('span', { text: '−24' }), gainSlider, h('span', { text: '+6' })),
      h('p', { class: 'field-error', 'data-err-for': `gain-${n}`, hidden: !errs[`gain-${n}`], text: errs[`gain-${n}`] || '' }),
      h('p', { class: 'field-warning', 'data-warn-for': `gain-${n}`, hidden: !(Number(o.gain_db) > 0), text: T('gainWarning') })));
    renderGainSettingsGraph();
    return wrap;
  }
  function delaySettingsEditor(o, n, errs) {
    const wrap = h('div', { class: 'settings-editor delay-settings' });
    const svg = S('svg', { id: 'delay-settings-graph', class: 'setting-graph delay-settings-graph', viewBox: '0 0 600 226', role: 'img', 'aria-label': T('delayGraphLabel') });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, svg));
    wrap.appendChild(h('p', { class: 'hint setting-graph-hint', text: T('delayGraphNote') }));
    const delayNumber = h('input', { id: 'delay-number', type: 'number', inputmode: 'decimal', min: 0, max: 20, step: 0.01, value: o.delay_ms, 'data-field': `delay-${n}`, class: errs[`delay-${n}`] ? 'invalid' : '', oninput: (event) => {
      const v = parseNum(event.target.value);
      if (Number.isFinite(v)) { o.delay_ms = v; delete A.inputErrors[`delay-${n}`]; $('delay-slider').value = String(Math.min(20, Math.max(0, v))); } else A.inputErrors[`delay-${n}`] = T('v.numberInvalid');
      renderDelaySettingsGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks(); updateFooter();
    } });
    const delaySlider = h('input', { id: 'delay-slider', type: 'range', min: 0, max: 20, step: 0.01, value: Math.min(20, Math.max(0, Number(o.delay_ms) || 0)), 'aria-label': `${T('delayLabel')}, ${T('unitMs')}`, oninput: (event) => {
      const v = Number(event.target.value); o.delay_ms = v; delete A.inputErrors[`delay-${n}`]; delayNumber.value = String(v);
      renderDelaySettingsGraph(); refreshSectionCards(); renderCanvas(); refreshInvalidMarks(); updateFooter();
    } });
    wrap.appendChild(h('div', { class: 'field settings-control-panel' },
      h('div', { class: 'control-label-row' }, h('label', { for: 'delay-number', class: 'control-label', text: T('delayLabel') }), h('span', { id: 'delay-distance', class: 'field-value', text: T('delayDistance', { cm: fmtNum(Number(o.delay_ms) * 34.3, 1) }) })),
      h('div', { class: 'input-with-unit delay-number-wrap' }, delayNumber, h('span', { text: T('unitMs') })),
      h('div', { class: 'slider-with-ends' }, h('span', { text: '0' }), delaySlider, h('span', { text: '20' })),
      h('p', { class: 'field-error', 'data-err-for': `delay-${n}`, hidden: !errs[`delay-${n}`], text: errs[`delay-${n}`] || '' })));
    renderDelaySettingsGraph();
    return wrap;
  }
  function polaritySettingsEditor(o) {
    const wrap = h('div', { class: 'settings-editor polarity-settings' });
    const svg = S('svg', { id: 'polarity-settings-graph', class: 'setting-graph polarity-settings-graph', viewBox: '0 0 600 190', role: 'img', 'aria-label': T('polarityGraphLabel') });
    wrap.appendChild(h('div', { class: 'setting-graph-frame' }, svg));
    const choices = h('div', { class: 'polarity-choices' }); const buttons = [];
    const setPolarity = (value) => {
      o.inverted = value;
      for (const button of buttons) { const selected = button.getAttribute('data-polarity') === (value ? 'inverted' : 'normal'); button.classList.toggle('active', selected); button.setAttribute('aria-pressed', selected ? 'true' : 'false'); }
      renderPolarityGraph(); refreshSectionCards(); renderCanvas();
    };
    for (const value of [false, true]) {
      const button = h('button', { type: 'button', class: `polarity-choice${Boolean(o.inverted) === value ? ' active' : ''}`, 'data-polarity': value ? 'inverted' : 'normal', 'aria-pressed': Boolean(o.inverted) === value ? 'true' : 'false', onclick: () => setPolarity(value) },
        h('strong', { text: value ? T('polarityInverted') : T('polarityNormal') }), h('span', { text: value ? T('polarityInvertedDesc') : T('polarityNormalDesc') }));
      buttons.push(button); choices.appendChild(button);
    }
    wrap.appendChild(choices);
    wrap.appendChild(h('p', { class: 'hint setting-graph-hint', text: T('polarityGraphHint') }));
    renderPolarityGraph();
    return wrap;
  }
  function renderSettingsDialog() {
    const dialog = $('section-dialog'); const section = A.settingsSection; const o = outputOf(A.selected);
    if (!dialog || !section || !o) return;
    const info = sectionInfo(section); if (!info) return;
    const n = o.output, errs = computeErrors();
    dialog.className = `modal section-dialog channel-${n}`;
    $('section-icon').replaceChildren(sectionIcon(section));
    $('section-eyebrow').textContent = T('sectionEyebrow', { n });
    $('section-title').textContent = info.label;
    $('section-subtitle').textContent = info.description;
    $('section-draft-note').textContent = T('sectionDraftNote');
    $('section-save').textContent = T('sectionSave');
    const body = $('section-body'); clear(body);
    const bypassWarning = sectionBypassWarning(section, n);
    if (bypassWarning) body.appendChild(bypassWarning);
    if (section === 'range') body.appendChild(rangeSettingsEditor(o, n, errs));
    else if (section === 'eq') body.appendChild(eqSettingsEditor(o, n, errs));
    else if (section === 'compressor') body.appendChild(compressorEditor(o, n, errs));
    else if (section === 'gain') body.appendChild(gainSettingsEditor(o, n, errs));
    else if (section === 'delay') body.appendChild(delaySettingsEditor(o, n, errs));
    else if (section === 'polarity') body.appendChild(polaritySettingsEditor(o));
    // The editors build their SVG off-DOM, so paint the instrument only after
    // it is attached and reachable by its id.
    if (section === 'range') renderRangeSettingsGraph();
    else if (section === 'eq') renderEqSettingsGraph();
    else if (section === 'compressor') renderCompressorGraph();
    else if (section === 'gain') renderGainSettingsGraph();
    else if (section === 'delay') renderDelaySettingsGraph();
    else if (section === 'polarity') renderPolarityGraph();
    refreshBypassUI();
  }
  function renderInspector() {
    const inspector = $('inspector'); clear(inspector); const o = outputOf(A.selected); if (!o) return;
    const n = o.output; const errs = computeErrors();
    inspector.className = `inspector channel-${n}`;
    const back = $('inspector-return');
    if (back) {
      back.hidden = false;
      back.className = `inspector-return channel-${n}`;
      $('inspector-return-back').textContent = T('backToScheme');
      $('inspector-return-out').textContent = `OUT ${String(n).padStart(2, '0')}`;
      $('inspector-return-name').textContent = outputName(o);
      back.setAttribute('aria-label', T('backToSchemeAria', { n: String(n).padStart(2, '0'), name: outputName(o) }));
      back.title = T('backToSchemeAria', { n: String(n).padStart(2, '0'), name: outputName(o) });
    }
    const switchInput = h('input', { type: 'checkbox', checked: o.enabled, onchange: (event) => toggleOutput(n, event.target.checked) });
    const name = outputName(o);
    inspector.appendChild(h('div', { class: 'inspector-head' },
      h('div', { class: 'inspector-title-block' }, h('div', { class: 'eyebrow', text: `OUT ${String(n).padStart(2, '0')}` }),
        h('h2', { id: 'inspector-title' }, h('span', { class: 'color-dot', 'aria-hidden': 'true' }),
          h('button', { type: 'button', id: 'output-name-edit', class: 'name-edit-btn', 'aria-label': T('outputNameEdit', { name }), title: T('outputNameEdit', { name }), onclick: () => openOutputNameDialog(n) },
            h('span', { class: 'name-edit-text', text: name }), h('span', { class: 'edit-pencil', 'aria-hidden': 'true', text: '✎' })))),
      h('div', { class: 'inspector-head-actions' }, h('label', { class: 'switch', title: T('enabledLabel') }, switchInput, h('span', { class: 'switch-track', 'aria-hidden': 'true' }), h('span', { text: o.enabled ? T('enabledOn') : T('enabledOff') })))));

    inspector.appendChild(h('div', { id: 'inspector-live', class: 'inspector-live', 'data-output': n },
      h('div', { id: 'inspector-live-meter', class: 'inspector-live-meter signal-level', role: 'meter', 'aria-label': T('liveRms', { n }), 'aria-valuemin': -72, 'aria-valuemax': 0, 'aria-valuenow': -72, 'aria-valuetext': T('liveConnecting') },
        h('span', { class: 'signal-level-head' }, h('span', { class: 'signal-level-label', text: T('levelShort') }), h('strong', { id: 'inspector-live-value', class: 'signal-level-value', text: '—' })),
        h('span', { class: 'signal-level-track', 'aria-hidden': 'true' }, h('span', { class: 'signal-level-rms' }), h('span', { class: 'signal-level-peak' })))));

    const sourceButtons = h('div', { class: 'segmented source-buttons', role: 'group', 'aria-label': T('sourceLabel') }, SOURCES.map((value) => h('button', { type: 'button', class: o.source === value ? 'active' : '', 'aria-pressed': o.source === value ? 'true' : 'false', text: value === 'sum' ? T('sourceSumShort') : value, onclick: () => { o.source = value; renderInspector(); renderCanvas(); } })));
    inspector.appendChild(h('div', { class: 'field' }, h('span', { class: 'field-label', text: T('sourceLabel') }), sourceButtons, h('p', { class: 'field-error', 'data-err-for': `source-${n}`, hidden: !errs[`source-${n}`], text: errs[`source-${n}`] || '' })));

    inspector.appendChild(h('div', { class: 'inspector-overview' },
      h('div', { class: 'inspector-overview-head' },
        h('div', { class: 'inspector-overview-heading' },
          h('span', { class: 'eyebrow', text: T('settingsOverview') }),
          h('button', { type: 'button', id: 'live-bypass-open', class: 'live-bypass-open', 'data-bypass-open': n, 'aria-haspopup': 'dialog', 'aria-controls': 'bypass-dialog', onclick: openBypassDialog },
            h('span', { class: 'live-bypass-open-label', text: T('bypassPanelTitle') }),
            h('span', { class: 'live-bypass-open-count', 'data-bypass-button-count': n, hidden: true, text: '' }))),
        h('p', { class: 'hint', text: T('settingsOverviewHint') })),
      h('div', { class: 'setting-cards' }, overviewCards(o, n, errs))));
    inspector.appendChild(h('button', { id: 'copy-settings', type: 'button', class: 'btn btn-secondary copy-settings-btn', text: T('copyButton'), onclick: openCopyDialog }));
    refreshInvalidMarks();
    refreshBypassUI();
    updateInspectorRuntime();
  }

  // --------------------------------- footer ---------------------------------
  function updateFooter() {
    $('footer').hidden = false;
    if (!A.draft) {
      $('footer').classList.remove('dirty', 'invalid');
      $('footer-scheme-status').hidden = true; $('footer-scheme-actions').hidden = true;
      updateAudioControls();
      return;
    }
    $('footer-scheme-status').hidden = false; $('footer-scheme-actions').hidden = false;
    const errs = computeErrors(); const keys = Object.keys(errs); const dirty = isDirty();
    const footer = $('footer'); footer.classList.toggle('dirty', dirty && !keys.length); footer.classList.toggle('invalid', Boolean(keys.length));
    const rev = A.view ? A.view.revision.revision : 1;
    if (keys.length) {
      $('dirty-title').textContent = T('hasErrors'); $('dirty-sub').textContent = T('errorsSub');
    } else if (dirty) {
      $('dirty-title').textContent = T('unsavedChanges'); $('dirty-sub').textContent = T('unsavedSub', { rev });
    } else {
      $('dirty-title').textContent = T('saved'); $('dirty-sub').textContent = T('savedSub', { rev, time: A.view && A.view.revision.created_utc ? shortTime(A.view.revision.created_utc) : T('saved').toLowerCase() });
    }
    $('scheme-rev').textContent = T('revPill', { n: rev });
    const blocked = keys.length > 0 || A.busy || A.applying;
    const cancelBlocked = A.busy || A.applying || !dirty;
    const saveBlocked = blocked || !dirty;
    $('btn-cancel').disabled = cancelBlocked;
    $('graph-cancel').disabled = cancelBlocked;
    $('btn-save').disabled = saveBlocked;
    $('graph-save').disabled = saveBlocked;
    $('btn-review').disabled = blocked || dirty;
    $('save-hint').textContent = dirty && !keys.length && !A.busy ? T('saveFirstReview') : '';
    $('scheme-name').classList.toggle('invalid', Boolean(errs.schemeName));
    $('scheme-name').setAttribute('aria-invalid', errs.schemeName ? 'true' : 'false');
    updateAudioControls();
  }
  function shortTime(value) {
    try { return new Intl.DateTimeFormat(A.lang === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit' }).format(new Date(value)); } catch (_) { return ''; }
  }
  function showBusy(text) { $('busy-text').textContent = text || T('checking'); $('busy-overlay').hidden = false; }
  function hideBusy() { $('busy-overlay').hidden = true; }

  async function discardDraftChanges() {
    if (A.busy || A.applying || !A.view || !isDirty()) return;
    const rev = A.view.revision.revision;
    if (!(await askConfirm(T('cancelChangesTitle'), T('cancelChangesBody', { rev }), T('cancelChangesConfirm'), T('discardCancel'), true))) return;
    if (A.busy || A.applying || !A.view) return;
    const draft = clone(A.view.revision.scheme);
    A.draft = draft; A.inputErrors = {}; A.saved = JSON.stringify(draft);
    if (!outputOf(A.selected)) A.selected = 1;
    $('scheme-name').value = draft.name || '';
    $('scheme-note').value = draft.note || '';
    renderCanvas(); renderInspector(); updateFooter();
    toast(T('draftCanceled'));
  }

  async function saveDraft() {
    if (A.busy || A.applying || !A.view) return false;
    const errs = computeErrors();
    if (Object.keys(errs).length) { toast(T('fixErrorsFirst'), 'error'); return false; }
    if (!isDirty()) { toast(T('notDirty'), 'info'); return true; }
    A.busy = true; updateFooter();
    try {
      const res = await api('/api/save', { id: A.view.id, expected_revision: A.view.revision.revision, scheme: clone(A.draft) });
      const selected = A.selected; applyView(res.view, { keepNotePanel: true }); A.selected = selected;
      renderCanvas(); renderInspector(); updateFooter();
      toast(T('savedToast', { rev: A.view.revision.revision }), 'success');
      refreshStateOnly();
      return true;
    } catch (err) {
      if (err.code === 'SCHEME_REVISION_CONFLICT' || err.code === 'INVALID_REQUEST') toast(T('savedConflict'), 'error');
      else toastError(err);
      return false;
    } finally { A.busy = false; updateFooter(); }
  }

  // --------------------------------- dialogs --------------------------------
  let confirmResolver = null; let confirmDialogResolveArmed = false;
  function askConfirm(title, message, okLabel, cancelLabel, danger) {
    return new Promise((resolve) => {
      confirmResolver = resolve;
      const dialog = $('confirm-dialog');
      $('confirm-title').textContent = title; $('confirm-message').textContent = message;
      $('confirm-ok').textContent = okLabel; $('confirm-cancel').textContent = cancelLabel;
      $('confirm-ok').classList.toggle('btn-danger', Boolean(danger)); $('confirm-ok').classList.toggle('btn-primary', !danger);
      $('confirm-cancel').hidden = !cancelLabel;
      dialog.returnValue = '';
      if (!dialog.open) dialog.showModal();
    });
  }
  function closeDialog(id) {
    const dialog = $(id); if (!dialog || !dialog.open) return;
    if (id === 'preview-dialog' && A.applying) return;
    if (id === 'bypass-dialog' && A.runtimeBusy) return;
    if (id === 'bypass-confirm-dialog' && A.runtimeBusy) return;
    dialog.close();
  }
  function showDrawer(id) {
    const dialog = $(id); if (dialog.open) return;
    if (id === 'schemes-dialog') renderSchemes(); else renderHistory();
    dialog.showModal();
  }
  function schemeIsActive(scheme) {
    if (!A.state) return false;
    const catalog = A.state.catalog; const active = catalog && catalog.ok ? catalog.data.active : {};
    if (active.dsp_profile && active.dsp_profile === `user_${scheme.id}_r${scheme.current_revision}`) return true;
    const attempts = A.state.history && A.state.history.ok ? A.state.history.attempts : [];
    const latest = attempts.find((a) => a.ok && a.verified_live);
    return Boolean(latest && latest.scheme_id === scheme.id && latest.revision === scheme.current_revision);
  }
  function renderSchemes() {
    const list = $('schemes-list'); clear(list);
    const state = A.state; if (!state) return;
    const schemes = state.schemes || {};
    if (!schemes.ok) { list.appendChild(h('div', { class: 'empty-note', text: T('schemesUnavailable', { message: errorText(schemes.error || {}) }) })); }
    else {
      const offered = schemes.schemes.filter((scheme) => schemeRequiredChannels(scheme) <= CHANNEL_COUNT && CHANNEL_COUNT > 0);
      if (!offered.length) list.appendChild(h('div', { class: 'empty-note', text: T('schemesEmpty') }));
      for (const scheme of offered) {
        const active = schemeIsActive(scheme); const open = A.view && A.view.id === scheme.id;
        const needed = schemeRequiredChannels(scheme);
        const unavailable = needed > CHANNEL_COUNT;
        const badges = [active ? h('span', { class: 'badge', text: T('activeBadge') }) : null, open ? h('span', { class: 'badge badge-amber', text: T('openBadge') }) : null];
        list.appendChild(h('div', { class: `scheme-row${open ? ' current' : ''}` },
          h('button', { type: 'button', class: 'scheme-open', disabled: unavailable, title: unavailable ? T('schemeNeedsOutputs', { needed, available: CHANNEL_COUNT }) : '', onclick: () => openSchemeById(scheme.id) }, h('strong', { text: scheme.name || scheme.id }), h('small', { text: `${T('revShort')} ${scheme.current_revision}${scheme.base && scheme.base.kind === 'builtin' ? ' · ' + templateName(scheme.base.id) : ''}${unavailable ? ' · ' + T('schemeNeedsOutputs', { needed, available: CHANNEL_COUNT }) : ''}` })),
          badges,
          h('button', { type: 'button', class: 'scheme-action scheme-export', 'aria-label': T('exportSchemeAria', { name: scheme.name || scheme.id, rev: scheme.current_revision }), title: T('exportSchemeTitle'), text: T('schemeExport'), onclick: () => exportScheme(scheme) }),
          h('button', { type: 'button', class: 'scheme-delete', 'aria-label': T('deleteSchemeAria', { name: scheme.name || scheme.id }), title: T('deleteSchemeAria', { name: scheme.name || scheme.id }), text: T('schemeDelete'), onclick: () => deleteScheme(scheme) })));
      }
      const hidden = schemes.schemes.length - offered.length;
      if (hidden > 0) list.appendChild(h('div', { class: 'empty-note', text: T('schemesHiddenForCard', { count: hidden, available: CHANNEL_COUNT }) }));
    }
    const bases = $('base-list'); clear(bases); const catalog = state.catalog || {};
    if (!catalog.ok) { bases.appendChild(h('div', { class: 'empty-note', text: T('baseUnavailable', { message: errorText(catalog.error || {}) }) })); return; }
    const templates = catalog.data.templates.filter((item) => item.available && Number(item.channels_needed || 2) <= CHANNEL_COUNT).slice().sort((a, b) => {
      const order = ['stereo_2_0', 'stereo_2_1', 'stereo_2way_4', 'stereo_3way_6', 'car_personal_6_0', 'car_standard_8ch', 'four_way_4_0']; return order.indexOf(a.id) - order.indexOf(b.id);
    });
    for (const base of templates) {
      bases.appendChild(h('div', { class: 'base-row' }, h('div', {}, h('strong', { text: templateName(base.id) }), h('small', { text: templateDesc(base.id) })), h('button', { type: 'button', class: 'btn btn-secondary', text: T('createBase'), onclick: () => createScheme(base.id) })));
    }
  }
  function formatPrevious(attempt) {
    const p = attempt.previous_scheme;
    if (p && typeof p === 'object') {
      const name = p.name || p.scheme_name || p.id || p.scheme_id;
      if (name) return p.revision !== undefined && p.revision !== null ? T('previousPersonal', { name, revision: p.revision }) : String(name);
    } else if (typeof p === 'string' && p) return p;
    return T('previousUnknown');
  }
  function renderHistory() {
    const list = $('history-list'); clear(list); const state = A.state; if (!state) return;
    const history = state.history || {};
    if (!history.ok) { list.appendChild(h('div', { class: 'empty-note', text: T('historyUnavailable', { message: errorText(history.error || {}) }) })); return; }
    if (!history.attempts.length) { list.appendChild(h('div', { class: 'empty-note', text: T('historyEmpty') })); return; }
    for (const attempt of history.attempts) {
      const success = Boolean(attempt.ok && attempt.verified_live);
      let when = attempt.timestamp_utc || attempt.finished_utc || ''; let display = when;
      try { if (when) display = new Intl.DateTimeFormat(A.lang === 'ru' ? 'ru-RU' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(when)); } catch (_) {}
      const error = attempt.error || {};
      const resultText = success ? T('applied') : `${T('notApplied')}${error.code ? ` (${error.code})` : ''}${error.message ? `: ${error.message}` : ''}`;
      list.appendChild(h('div', { class: `history-row${success ? '' : ' failed'}` },
        h('div', { class: 'history-top' }, h('strong', { text: `${attempt.scheme_name || T('historyUnknownScheme')} · ${T('revShort')} ${attempt.revision !== undefined ? attempt.revision : '—'}` }), h('span', { class: `badge ${success ? '' : 'badge-red'}`, text: success ? T('applied') : T('notApplied') })),
        h('p', { text: `${T('resultLabel')}: ${resultText}` }), h('p', { text: `${T('previousLabel')}: ${formatPrevious(attempt)}` }), display ? h('time', { dateTime: when, text: display }) : null));
    }
  }

  // ---------------------------- preview and apply ----------------------------
  function renderPreview() {
    if (!A.plan || !A.view) return;
    const preview = A.plan.preview; const scheme = A.view.revision.scheme; const body = $('preview-body'); clear(body);
    const facts = [
      [T('reviewScheme'), `${scheme.name || T('unnamed')} · ${T('revShort')} ${preview.revision}`],
      [T('reviewDevice'), preview.card && preview.card.card_id ? T('reviewDeviceValue', { card: preview.card.card_id, device: preview.card.device !== undefined ? preview.card.device : '—' }) : '—'],
      [T('reviewFormat'), preview.selected && preview.selected.rate ? `${fmtNum(preview.selected.rate, 0)} ${T('unitHz')} · ${preview.selected.format || '—'}` : '—'],
      [T('reviewBasis'), hasString(`basis.${preview.preview_basis}`) ? T(`basis.${preview.preview_basis}`) : T('basisUnknown')],
    ];
    body.appendChild(h('div', { class: 'review-summary' }, facts.map((fact) => h('div', { class: 'review-fact' }, h('small', { text: fact[0] }), h('strong', { text: fact[1] })))));
    body.appendChild(h('p', { class: 'review-warning', text: T('reviewInterrupt') }));
    if (Array.isArray(preview.warnings) && preview.warnings.length) body.appendChild(h('div', { class: 'review-warning', role: 'note' }, preview.warnings.map((warning) => h('p', { text: String(warning) }))));
    const errorBox = h('div', { id: 'review-error', class: 'review-error', role: 'alert', hidden: !A.previewError, text: A.previewError || '' });
    body.appendChild(errorBox);
    body.appendChild(h('div', { class: 'eyebrow', style: null, text: T('reviewOutputs') }));
    const list = h('div', { class: 'review-list' });
    let shown = 0;
    for (const o of (scheme.outputs || []).filter((item) => item.output >= 1 && item.output <= CHANNEL_COUNT)) {
      if (o.enabled) shown += 1;
      list.appendChild(h('div', { class: `review-row channel-${o.output}${o.enabled ? '' : ' off'}` }, h('span', { class: 'review-num', text: String(o.output).padStart(2, '0') }), h('span', { class: 'review-dot' }), h('strong', { text: outputName(o) }), h('span', { class: 'review-detail', text: `${sourceShort(o.source)} · ${rangeShort(o)} · ${fmtGain(o.gain_db)} · ${fmtDelay(o.delay_ms)} · ${o.inverted ? T('polarityInverted') : T('polarityNormal')}` })));
    }
    if (!shown) list.appendChild(h('div', { class: 'empty-note', text: T('reviewNoOutputs') }));
    body.appendChild(list);
    $('confirm-apply').checked = false; $('confirm-apply').disabled = A.applying;
    $('preview-apply').disabled = true; $('preview-apply').querySelector('span:last-child').textContent = T('applyNow');
    $('preview-apply').hidden = false; $('preview-cancel').disabled = false; $('preview-cancel').textContent = T('cancel');
    const headClose = $('preview-dialog').querySelector('.icon-btn'); if (headClose) headClose.disabled = false;
  }
  async function reviewScheme() {
    if (A.busy || A.applying || !A.view) return;
    if (isDirty()) { toast(T('saveFirstReview'), 'warn'); return; }
    const errs = computeErrors(); if (Object.keys(errs).length) { toast(T('fixErrorsFirst'), 'error'); return; }
    A.busy = true; updateFooter(); showBusy(T('preparingPreview'));
    try {
      const res = await api('/api/preview', { id: A.view.id, revision: A.view.revision.revision });
      A.plan = res; A.previewError = '';
      renderPreview(); if (!$('preview-dialog').open) $('preview-dialog').showModal();
    } catch (err) { toastError(err); if (err.code === 'PLAN_STALE' || err.code === 'SCHEME_REVISION_CONFLICT') refreshStateOnly(); }
    finally { A.busy = false; hideBusy(); updateFooter(); }
  }
  function formatPreviewError(err) {
    let text = `${T('applyFailed')}\n${errorText(err)}`;
    if (err && err.rolled_back) text += `\n${T('rolledBack')}`;
    return `${text}\n${T('previewAgain')}`;
  }
  async function applyPlan() {
    if (A.applying || !A.plan || !$('confirm-apply').checked) return;
    A.applying = true; A.previewError = '';
    $('confirm-apply').disabled = true; $('preview-apply').disabled = true; $('preview-cancel').disabled = true;
    $('preview-apply').querySelector('span:last-child').textContent = T('applying');
    const headClose = $('preview-dialog').querySelector('.icon-btn'); if (headClose) headClose.disabled = true;
    const box = $('review-error'); if (box) { box.hidden = true; box.textContent = ''; }
    const token = A.plan.confirm_token;
    try {
      await api('/api/apply', { confirmed: true, confirm_token: token });
      A.applying = false; A.plan = null; $('preview-dialog').close();
      toast(T('appliedToast'), 'success', 6500);
      await refreshStateOnly();
      try {
        const id = A.view.id; const res = await api('/api/open', { id }); applyView(res.view, { keepNotePanel: true }); renderCanvas(); renderInspector(); updateFooter();
      } catch (err) { toastError(err); }
    } catch (err) {
      A.applying = false; A.plan = null; A.previewError = formatPreviewError(err);
      const currentBox = $('review-error'); if (currentBox) { currentBox.textContent = A.previewError; currentBox.hidden = false; }
      $('confirm-apply').checked = false; $('confirm-apply').disabled = true; $('preview-apply').disabled = true;
      $('preview-apply').querySelector('span:last-child').textContent = T('applyNow'); $('preview-cancel').disabled = false; $('preview-cancel').textContent = T('close');
      if (headClose) headClose.disabled = false;
      if (!err.authExpired) { await refreshStateOnly(); try { const res = await api('/api/open', { id: A.view.id }); if (!isDirty()) { const sel = A.selected; applyView(res.view, { keepNotePanel: true }); A.selected = sel; renderCanvas(); renderInspector(); updateFooter(); } } catch (_) {} }
      $('confirm-apply').disabled = true; $('preview-apply').disabled = true;
      if (!err.authExpired) { $('confirm-apply').checked = false; $('preview-apply').querySelector('span:last-child').textContent = T('applyNow'); $('preview-cancel').disabled = false; $('preview-cancel').textContent = T('close'); if (headClose) headClose.disabled = false; }
    } finally { updateFooter(); }
  }

  // ------------------------------- event wiring ------------------------------
  function wire() {
    $('pair-form').addEventListener('submit', submitPair);
    $('btn-output-quality').addEventListener('click', openOutputQuality);
    $('quality-save').addEventListener('click', saveOutputQuality);
    $('btn-playback').addEventListener('click', togglePlayback);
    $('btn-restart-audio').addEventListener('click', restartAudio);
    $('pair-code').addEventListener('input', (event) => {
      const digits = event.target.value.replace(/\D/g, '').slice(0, 4);
      event.target.value = digits;
      if (!$('pair-error').hidden && digits.length === 4) $('pair-error').hidden = true;
    });
    for (const button of document.querySelectorAll('[data-set-lang]')) button.addEventListener('click', () => setLanguage(button.getAttribute('data-set-lang'), true));
    $('btn-schemes').addEventListener('click', () => showDrawer('schemes-dialog'));
    $('scheme-import-button').addEventListener('click', () => {
      if (A.busy || A.applying) { toast(T('busyPleaseWait'), 'warn'); return; }
      const input = $('scheme-import-file'); input.value = ''; input.click();
    });
    $('scheme-import-file').addEventListener('change', async () => {
      const input = $('scheme-import-file');
      const file = input.files && input.files[0];
      if (!file) return;
      try { await importSchemeFile(file); } finally { input.value = ''; }
    });
    $('btn-history').addEventListener('click', () => showDrawer('history-dialog'));
    $('welcome-open').addEventListener('click', () => showDrawer('schemes-dialog'));
    $('welcome-new').addEventListener('click', () => showDrawer('schemes-dialog'));
    $('btn-save').addEventListener('click', saveDraft);
    $('btn-cancel').addEventListener('click', discardDraftChanges);
    $('graph-save').addEventListener('click', saveDraft);
    $('graph-cancel').addEventListener('click', discardDraftChanges);
    $('btn-review').addEventListener('click', reviewScheme);
    $('inspector-return').addEventListener('click', () => {
      const node = $('signal-map').querySelector(`.signal-node[data-output="${A.selected}"]`);
      if (!node) return;
      node.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
      try { node.focus({ preventScroll: true }); } catch (_) { node.focus(); }
    });
    $('scheme-info-edit').addEventListener('click', openSchemeInfoDialog);
    $('scheme-info-save').addEventListener('click', saveSchemeInfoDialog);
    $('scheme-name').addEventListener('input', (event) => {
      const problem = schemeNameProblem(event.target.value); const error = $('scheme-name-error');
      event.target.classList.toggle('invalid', Boolean(problem)); event.target.setAttribute('aria-invalid', problem ? 'true' : 'false');
      error.textContent = problem; error.hidden = !problem;
    });
    $('output-name-save').addEventListener('click', saveOutputNameDialog);
    $('output-name').addEventListener('input', (event) => {
      const problem = outputNameProblem(outputOf(A.nameEditOutput), event.target.value); const error = $('output-name-error');
      event.target.classList.toggle('invalid', Boolean(problem)); event.target.setAttribute('aria-invalid', problem ? 'true' : 'false');
      error.textContent = problem; error.hidden = !problem;
    });
    $('confirm-apply').addEventListener('change', (event) => { $('preview-apply').disabled = A.applying || !A.plan || !event.target.checked; });
    $('preview-apply').addEventListener('click', applyPlan);
    $('copy-confirm').addEventListener('click', applyCopySettings);
    $('section-save').addEventListener('click', commitSettingsSection);
    $('preview-cancel').addEventListener('click', () => closeDialog('preview-dialog'));
    for (const button of document.querySelectorAll('[data-close-dialog]')) button.addEventListener('click', () => closeDialog(button.getAttribute('data-close-dialog')));
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) closeDialog(dialog.id);
      });
    }
    $('confirm-dialog').addEventListener('close', () => {
      const resolve = confirmResolver; confirmResolver = null; if (resolve) resolve($('confirm-dialog').returnValue === 'ok');
    });
    $('confirm-ok').addEventListener('click', () => { $('confirm-dialog').returnValue = 'ok'; $('confirm-dialog').close(); });
    $('confirm-cancel').addEventListener('click', () => { $('confirm-dialog').returnValue = 'cancel'; $('confirm-dialog').close(); });
    const bypassDialog = $('bypass-dialog');
    $('bypass-dialog-apply').addEventListener('click', () => {
      commitRuntimeBypass(Number(bypassDialog.getAttribute('data-output')));
    });
    $('bypass-dialog-cancel').addEventListener('click', closeBypassDialog);
    bypassDialog.addEventListener('cancel', (event) => {
      if (A.runtimeBusy || audioBusy()) event.preventDefault();
    });
    bypassDialog.addEventListener('close', () => {
      closeBypassConfirmation();
      A.bypassPending = null; A.bypassOutput = null;
      refreshBypassUI();
    });
    const bypassConfirmDialog = $('bypass-confirm-dialog');
    $('bypass-confirm-ack').addEventListener('change', refreshBypassConfirmationUI);
    $('bypass-confirm-submit').addEventListener('click', () => {
      confirmRuntimeBypass(Number(bypassConfirmDialog.getAttribute('data-output')));
    });
    $('bypass-confirm-cancel').addEventListener('click', closeBypassConfirmation);
    bypassConfirmDialog.addEventListener('cancel', (event) => {
      if (A.runtimeBusy || audioBusy()) event.preventDefault();
    });
    bypassConfirmDialog.addEventListener('close', () => { $('bypass-confirm-ack').checked = false; refreshBypassConfirmationUI(); });
    $('section-dialog').addEventListener('close', () => {
      const snapshot = A.sectionSnapshot; A.sectionSnapshot = null; A.settingsSection = null;
      if (!snapshot) return;
      const output = outputOf(snapshot.output);
      if (output && A.draft) {
        for (const key of Object.keys(output)) delete output[key];
        Object.assign(output, clone(snapshot.state));
        A.inputErrors = clone(snapshot.errors);
        renderInspector(); renderCanvas(); updateFooter();
        toast(T('sectionCanceled'));
      }
    });
    $('preview-dialog').addEventListener('cancel', (event) => { if (A.applying) event.preventDefault(); });
    window.addEventListener('beforeunload', (event) => {
      if (A.draft && isDirty()) { event.preventDefault(); event.returnValue = ''; }
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => drawSignalWires()).observe($('signal-map'));
    else window.addEventListener('resize', drawSignalWires);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { clearTimeout(A.runtimeTimer); A.runtimeTimer = null; clearTimeout(A.playbackTimer); A.playbackTimer = null; }
      else if (A.csrf) pollRuntime();
    });
  }

  async function boot() {
    applyStaticLanguage(); wire();
    try { await loadState(); } catch (err) { showPair(T('bootError')); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
