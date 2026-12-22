(function () {
  var query = __QUERY__;
  var overlayId = 'vsk-overlay';
  var styleId = 'vsk-style';
  var oldOverlay = document.getElementById(overlayId);
  if (oldOverlay) oldOverlay.remove();
  var oldStyle = document.getElementById(styleId);
  if (oldStyle) oldStyle.remove();

  // Each launch gets its own session. Late responses from a closed overlay
  // must not touch the new screen or resume playback behind the user's back.
  var sessionId = Date.now() + ':' + Math.random();
  window.__volumioVoiceSearchSessionId = sessionId;
  function isActive() {
    return window.__volumioVoiceSearchSessionId === sessionId;
  }

  var uiScaleStyle = document.getElementById('vb-ui-scale');
  if (uiScaleStyle) uiScaleStyle.disabled = true;

  var style = document.createElement('style');
  style.id = styleId;
  style.textContent = [
    '#vsk-overlay {position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483647;background:#0b0d12;color:#f2f5fa;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;display:flex;flex-direction:column;}',
    '#vsk-overlay * {box-sizing:border-box;}',
    '#vsk-overlay [hidden] {display:none !important;}',
    '#vsk-header {display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(255,255,255,.08);background:#121722;}',
    '#vsk-title {flex:1;min-width:0;font-size:18px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '#vsk-close {flex:none;border:0;border-radius:14px;background:rgba(255,255,255,.08);color:#ffffff;font-size:38px;line-height:1;height:54px;min-width:58px;padding:0 12px;}',
    '#vsk-body {flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:8px 14px 30px;}',
    '#vsk-hint {padding:8px 4px 0;font-size:14px;color:#8e99ad;}',
    '#vsk-status {flex:none;padding:10px 16px;border-top:1px solid rgba(255,255,255,.08);font-size:14px;line-height:1.4;color:#ffd38a;background:#121722;}',
    '.vsk-section {margin-top:18px;}',
    '.vsk-section-title {display:flex;align-items:center;justify-content:space-between;gap:12px;margin:0 4px 8px;color:#aab6ca;font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;}',
    '.vsk-count {color:#748198;font-weight:600;letter-spacing:0;}',
    '.vsk-item {display:flex;align-items:center;gap:12px;width:100%;min-height:72px;margin:5px 0;padding:8px;border:1px solid rgba(255,255,255,.06);border-radius:14px;background:rgba(255,255,255,.04);color:inherit;text-align:left;font:inherit;}',
    '.vsk-item:active {background:rgba(255,255,255,.12);}',
    '.vsk-item:disabled {opacity:.5;}',
    '.vsk-art {position:relative;display:flex;align-items:center;justify-content:center;flex:0 0 56px;width:56px;height:56px;overflow:hidden;border-radius:12px;background:linear-gradient(145deg,#252c3d,#111621);color:rgba(255,255,255,.35);font-size:26px;}',
    '.vsk-art img {position:absolute;top:0;right:0;bottom:0;left:0;width:100%;height:100%;object-fit:cover;}',
    '.vsk-text {display:flex;flex:1;min-width:0;flex-direction:column;gap:3px;}',
    '.vsk-name {font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.vsk-sub {font-size:13px;color:#8e99ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.vsk-dur {flex:none;color:#8e99ad;font-size:13px;font-variant-numeric:tabular-nums;}',
    '.vsk-state {display:flex;flex-direction:column;align-items:center;gap:18px;padding:36px 12px;color:#aab6ca;text-align:center;font-size:16px;line-height:1.5;}',
    '.vsk-state.vsk-error {color:#ffb3bf;}',
    '.vsk-retry {min-width:190px;min-height:54px;padding:0 24px;border:0;border-radius:27px;background:#2d5bd1;color:#ffffff;font:inherit;font-weight:600;}',
    '.vsk-retry:active {background:#2449aa;}'
  ].join('\n');
  document.head.appendChild(style);

  var previousOverflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = 'hidden';

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function bridge(open) {
    try {
      if (window.VolumioBrowser && window.VolumioBrowser.setOverlayOpen) {
        window.VolumioBrowser.setOverlayOpen(!!open);
      }
    } catch (e) {}
  }

  var overlay = el('div');
  overlay.id = overlayId;
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');

  var header = el('div');
  header.id = 'vsk-header';
  var title = el('div', '', 'Поиск: ' + query);
  title.id = 'vsk-title';
  var closeButton = el('button', '', '×');
  closeButton.id = 'vsk-close';
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Закрыть поиск');
  header.appendChild(title);
  header.appendChild(closeButton);

  var body = el('div');
  body.id = 'vsk-body';
  var status = el('div');
  status.id = 'vsk-status';
  status.setAttribute('role', 'status');
  status.hidden = true;

  overlay.appendChild(header);
  overlay.appendChild(body);
  overlay.appendChild(status);
  document.body.appendChild(overlay);

  var SEARCH_ATTEMPTS = 3;
  var SEARCH_TIMEOUT_MS = 8000;
  var PLAY_TIMEOUT_MS = 15000;
  var START_TIMEOUT_MS = 15000;
  var MAX_PER_SOURCE = 5;

  var searchSerial = 0;
  var itemButtons = [];
  var busy = false;
  var playAttempted = false;

  function buildUrl(path, params) {
    if (!params) return path;
    var parts = [];
    Object.keys(params).forEach(function (key) {
      if (params[key] !== undefined && params[key] !== null) {
        parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(params[key]));
      }
    });
    return parts.length ? path + '?' + parts.join('&') : path;
  }

  function problem(code, message) {
    return {code: code, message: message || ''};
  }

  function delay(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function requestJson(method, path, params, payload, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var controller = typeof AbortController === 'function' ? new AbortController() : null;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        if (controller) {
          try { controller.abort(); } catch (e) {}
        }
        reject(problem('timeout', 'сервер не ответил вовремя'));
      }, timeoutMs);
      var options = {
        method: method,
        credentials: 'same-origin',
        headers: {'Accept': 'application/json'}
      };
      if (controller) options.signal = controller.signal;
      if (payload !== undefined) {
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(payload);
      }
      function finish(error, value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      }
      fetch(buildUrl(path, params), options).then(function (response) {
        return response.text().then(function (text) {
          return {response: response, text: text};
        });
      }).then(function (result) {
        if (settled) return;
        var data = null;
        if (result.text) {
          try { data = JSON.parse(result.text); } catch (e) { data = result.text; }
        }
        if (!result.response.ok) {
          var detail = '';
          if (data && typeof data === 'object') detail = errorText(data.error) || errorText(data.message);
          else if (typeof data === 'string' && data.length <= 160) detail = data;
          finish(problem('http', detail || ('HTTP ' + result.response.status)));
          return;
        }
        if (data && typeof data === 'object' && !Array.isArray(data)) {
          if (data.error) {
            finish(problem('server', errorText(data.error)));
            return;
          }
          if (data.success === false) {
            finish(problem('server', errorText(data.message) || 'операция отклонена'));
            return;
          }
        }
        finish(null, data === null ? {} : data);
      }).catch(function (error) {
        if (settled) return;
        if (error && error.code && error.message !== undefined) finish(error);
        else finish(problem('network', 'нет связи с Volumio'));
      });
    });
  }

  function apiGet(path, params, timeoutMs) {
    return requestJson('GET', path, params, undefined, timeoutMs);
  }

  function apiPost(path, payload, timeoutMs) {
    return requestJson('POST', path, null, payload, timeoutMs);
  }

  function errorText(value) {
    if (typeof value === 'string') return value.trim();
    if (value && typeof value.message === 'string') return value.message.trim();
    return '';
  }

  function humanMessage(error) {
    if (!error) return 'неизвестная ошибка';
    if (error.code === 'timeout') return 'сервер не ответил вовремя';
    if (error.code === 'network') return 'нет связи с Volumio';
    if (error.code === 'http') return 'ошибка сервера (' + (error.message || 'HTTP') + ')';
    if (error.code === 'server') return 'сервис сообщил об ошибке' + (error.message ? ': ' + error.message : '');
    return error.message || String(error);
  }

  function setStatus(message) {
    status.textContent = message || '';
    status.hidden = !message;
  }

  function setButtonsDisabled(disabled) {
    itemButtons.forEach(function (button) { button.disabled = !!disabled; });
  }

  function displayTitle(item) {
    return item.title || item.name || 'Без названия';
  }

  function subtitleOf(item) {
    var parts = [];
    if (item.artist) parts.push(item.artist);
    if (item.album) parts.push(item.album);
    return parts.join(' · ');
  }

  function formatTime(value) {
    var seconds = Math.round(Number(value) || 0);
    if (seconds <= 0) return '';
    var minutes = Math.floor(seconds / 60);
    var rest = seconds % 60;
    return minutes + ':' + (rest < 10 ? '0' : '') + rest;
  }

  function artUrl(value) {
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    return value.charAt(0) === '/' ? value : '/' + value;
  }

  function normalizeSections(data) {
    var lists = data && data.navigation && Array.isArray(data.navigation.lists)
      ? data.navigation.lists
      : (Array.isArray(data) ? data : []);
    var result = [];
    var loose = [];
    lists.forEach(function (entry) {
      if (!entry) return;
      if (Array.isArray(entry.items)) {
        if (loose.length) {
          result.push({title: '', items: loose});
          loose = [];
        }
        result.push({title: entry.title || '', items: entry.items});
      } else {
        loose.push(entry);
      }
    });
    if (loose.length) result.push({title: '', items: loose});
    return result;
  }

  // Only songs that can be sent straight to replaceAndPlay. Folder rows,
  // headings and "folder with favourites" records are deliberately ignored.
  function isDirectSong(item) {
    if (!item || typeof item !== 'object') return false;
    var type = String(item.type || '').trim().toLowerCase();
    return (type === 'song' || type === 'track')
      && !!String(item.service || '').trim()
      && !!String(item.uri || '').trim();
  }

  function sourceTitle(service) {
    var key = String(service || '').toLowerCase();
    if (key === 'zvuk' || key === 'sberzvuk') return 'Звук';
    if (key === 'yandex_music' || key === 'yandex') return 'Яндекс Музыка';
    if (key === 'mpd') return 'Локальная музыка';
    if (key === 'webradio') return 'Радио';
    return key || 'Другой источник';
  }

  function collectGroups(data) {
    var groups = {};
    var order = [];
    normalizeSections(data).forEach(function (section) {
      (Array.isArray(section.items) ? section.items : []).forEach(function (item) {
        if (!isDirectSong(item)) return;
        var key = 's:' + String(item.service).trim().toLowerCase();
        var group = groups[key];
        if (!group) {
          group = {title: sourceTitle(item.service), items: [], seen: {}};
          groups[key] = group;
          order.push(key);
        }
        if (group.items.length >= MAX_PER_SOURCE) return;
        var uriKey = '$' + String(item.uri);
        if (group.seen[uriKey]) return;
        group.seen[uriKey] = true;
        group.items.push(item);
      });
    });
    return order.map(function (key) { return groups[key]; });
  }

  function makeArt(item) {
    var box = el('div', 'vsk-art');
    box.appendChild(el('span', '', '♪'));
    var url = artUrl(item.albumart);
    if (url) {
      var img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = url;
      img.addEventListener('error', function () { img.remove(); });
      box.appendChild(img);
    }
    return box;
  }

  function makeItem(item) {
    var button = el('button', 'vsk-item');
    button.type = 'button';
    button.appendChild(makeArt(item));
    var text = el('span', 'vsk-text');
    text.appendChild(el('span', 'vsk-name', displayTitle(item)));
    var subtitle = subtitleOf(item);
    if (subtitle) text.appendChild(el('span', 'vsk-sub', subtitle));
    button.appendChild(text);
    var duration = formatTime(item.duration);
    if (duration) button.appendChild(el('span', 'vsk-dur', duration));
    button.addEventListener('click', function () {
      if (!isActive() || busy) return;
      launchSong(item);
    });
    return button;
  }

  function renderGroups(groups) {
    body.innerHTML = '';
    itemButtons = [];
    var hint = el('div', '', 'Нажмите на песню, чтобы включить её.');
    hint.id = 'vsk-hint';
    body.appendChild(hint);
    groups.forEach(function (group) {
      if (!group.items.length) return;
      var block = el('div', 'vsk-section');
      var heading = el('div', 'vsk-section-title');
      heading.appendChild(el('span', '', group.title));
      heading.appendChild(el('span', 'vsk-count', String(group.items.length)));
      block.appendChild(heading);
      group.items.forEach(function (item) {
        var button = makeItem(item);
        itemButtons.push(button);
        block.appendChild(button);
      });
      body.appendChild(block);
    });
  }

  function showState(message, isError, withRetry) {
    body.innerHTML = '';
    itemButtons = [];
    var node = el('div', 'vsk-state' + (isError ? ' vsk-error' : ''));
    node.appendChild(el('div', '', message));
    if (withRetry) {
      var retry = el('button', 'vsk-retry', 'Повторить поиск');
      retry.type = 'button';
      retry.addEventListener('click', function () {
        if (isActive()) startSearch();
      });
      node.appendChild(retry);
    }
    body.appendChild(node);
  }

  function startSearch() {
    if (!isActive()) return;
    var serial = ++searchSerial;
    busy = false;
    setStatus('');
    showState('Ищу песни…', false, false);
    attemptSearch(1, serial);
  }

  function attemptSearch(attempt, serial) {
    if (!isActive() || serial !== searchSerial) return;
    apiGet('/api/v1/search', {query: query}, SEARCH_TIMEOUT_MS).then(function (data) {
      if (!isActive() || serial !== searchSerial) return;
      var groups = collectGroups(data);
      if (groups.length) {
        renderGroups(groups);
        return;
      }
      scheduleSearchRetry(attempt, serial, null);
    }, function (error) {
      scheduleSearchRetry(attempt, serial, error || problem('network', ''));
    });
  }

  function scheduleSearchRetry(attempt, serial, error) {
    if (!isActive() || serial !== searchSerial) return;
    if (attempt < SEARCH_ATTEMPTS) {
      setTimeout(function () {
        if (isActive() && serial === searchSerial) attemptSearch(attempt + 1, serial);
      }, attempt * 700);
      return;
    }
    if (error) {
      showState('Не удалось выполнить поиск: ' + humanMessage(error) + '.', true, true);
    } else {
      showState('По запросу «' + query + '» не нашлось песен. Попробуйте назвать песню или исполнителя иначе.', false, true);
    }
  }

  function normalizedUri(value) {
    var text = String(value || '');
    try { text = decodeURIComponent(text); } catch (e) {}
    text = text.replace(/^\/+/, '');
    text = text.replace(/^(music-library|mnt)\//, '');
    return text;
  }

  function sameTrack(state, item) {
    if (!state) return false;
    var expected = normalizedUri(item.uri);
    var actual = normalizedUri(state.uri);
    return !!expected && actual === expected;
  }

  function waitUntilStarted(item) {
    var deadline = Date.now() + START_TIMEOUT_MS;
    function poll() {
      if (!isActive()) return Promise.reject(problem('cancelled', ''));
      return apiGet('/api/v1/getState', null, 3500).then(function (state) {
        if (state && state.status === 'play' && sameTrack(state, item)) return state;
        if (Date.now() >= deadline) return Promise.reject(problem('not-started', ''));
        return delay(650).then(poll);
      }, function (error) {
        if (Date.now() >= deadline) return Promise.reject(error);
        return delay(650).then(poll);
      });
    }
    return poll();
  }

  function launchSong(item) {
    if (!isActive() || busy || !isDirectSong(item)) return;
    busy = true;
    playAttempted = true;
    setButtonsDisabled(true);
    setStatus('Запускаю…');
    // Volumio accepts either {item, list, index} or one flat item. The flat
    // form avoids the index:0/empty-list failure and starts exactly this song.
    apiPost('/api/v1/replaceAndPlay', item, PLAY_TIMEOUT_MS).then(function () {
      if (!isActive()) return Promise.reject(problem('cancelled', ''));
      return waitUntilStarted(item);
    }).then(function () {
      if (!isActive()) return;
      closeOverlay('played');
    }).catch(function (error) {
      if (!isActive()) return;
      busy = false;
      setButtonsDisabled(false);
      if (error && error.code === 'cancelled') return;
      if (error && error.code === 'not-started') {
        setStatus('Песня не запустилась. Выберите другую или нажмите на неё ещё раз.');
      } else {
        setStatus('Не удалось запустить: ' + humanMessage(error) + '. Выберите другую песню.');
      }
    });
  }

  function closeOverlay(outcome) {
    if (!isActive()) return;
    window.__volumioVoiceSearchSessionId = null;
    if (uiScaleStyle) uiScaleStyle.disabled = false;
    bridge(false);
    try {
      if (window.VolumioBrowser && window.VolumioBrowser.onVoiceOverlayClosed) {
        window.VolumioBrowser.onVoiceOverlayClosed(outcome || 'cancelled');
      }
    } catch (e) {}
    document.documentElement.style.overflow = previousOverflow;
    overlay.remove();
    style.remove();
    window.__volumioVoiceSearchClose = null;
  }

  closeButton.addEventListener('click', function () {
    closeOverlay(playAttempted ? 'failed' : 'cancelled');
  });
  window.__volumioVoiceSearchClose = function () {
    closeOverlay(playAttempted ? 'failed' : 'cancelled');
  };

  bridge(true);
  startSearch();
})();
