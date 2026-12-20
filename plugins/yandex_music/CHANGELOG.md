# История изменений

## 0.2.0

Форк оригинального плагина Yandex Music для Volumio (автор Chaa,
[achechulin/volumio-plugins-sources](https://github.com/achechulin/volumio-plugins-sources)).

- Три режима качества: «Авто» (FLAC → MP3 320), «MP3 320» и «Экономия».
- Lossless FLAC/FLAC-in-MP4 через локальный loopback-прокси с `Content-Type`,
  Range и AES-128-CTR для `encraw`; fallback на MP3 при отказе API.
- Фактические частота, разрядность и битрейт из `ffprobe`, а не из догадок
  по формату вывода MPD.
- Качество из замера применяется и к состоянию MPD: MP3 показывается как
  MP3 320 без ложных «32 bit», FLAC — с измеренными параметрами.
- Токен после входа скрыт из WebUI.
- Самообновление форка через общий `plugin-update` с проверкой SHA и откатом.
- Метаданные автора, лицензия ISC, тесты, CI и релизный ZIP для RAV62.

Оригинал 0.1.0 и его история — в проекте Chaa.
