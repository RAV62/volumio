(function () {
  var query = __QUERY__;
  var overlayId = 'vsk-overlay';
  var styleId = 'vsk-style';
  var oldOverlay = document.getElementById(overlayId);
  if (oldOverlay) oldOverlay.remove();
  var oldStyle = document.getElementById(styleId);
  if (oldStyle) oldStyle.remove();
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
    '#vsk-back, #vsk-close {flex:none;border:0;border-radius:14px;background:rgba(255,255,255,.08);color:#f2f5fa;font-size:30px;line-height:1;height:54px;min-width:54px;padding:0 12px;}',
    '#vsk-close {color:#ffffff;font-size:38px;min-width:58px;}',
    '#vsk-body {flex:1;overflow-y:auto;-webkit-overflow-scrolling:touch;padding:8px 14px 30px;}',
    '#vsk-status {flex:none;padding:8px 16px;border-top:1px solid rgba(255,255,255,.08);font-size:13px;color:#ffb3bf;background:#121722;}',
    '.vsk-section {margin-top:18px;}',
    '.vsk-section-title {margin:0 4px 8px;color:#8e99ad;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;}',
    '.vsk-item {display:flex;align-items:center;gap:12px;width:100%;margin:5px 0;padding:8px;border:1px solid rgba(255,255,255,.06);border-radius:14px;background:rgba(255,255,255,.04);color:inherit;text-align:left;font:inherit;}',
    '.vsk-item:active {background:rgba(255,255,255,.12);}',
    '.vsk-art {position:relative;display:flex;align-items:center;justify-content:center;flex:0 0 56px;width:56px;height:56px;overflow:hidden;border-radius:12px;background:linear-gradient(145deg,#252c3d,#111621);color:rgba(255,255,255,.35);font-size:26px;}',
    '.vsk-art img {position:absolute;top:0;right:0;bottom:0;left:0;width:100%;height:100%;object-fit:cover;}',
    '.vsk-text {display:flex;flex:1;min-width:0;flex-direction:column;gap:3px;}',
    '.vsk-name {font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.vsk-sub {font-size:13px;color:#8e99ad;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.vsk-dur {flex:none;color:#8e99ad;font-size:13px;font-variant-numeric:tabular-nums;}',
    '.vsk-state {padding:28px 8px;color:#8e99ad;text-align:center;font-size:15px;line-height:1.5;}',
    '.vsk-state.vsk-error {color:#ffb3bf;}'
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

  var header = el('div');
  header.id = 'vsk-header';
  var backButton = el('button', '', '←');
  backButton.id = 'vsk-back';
  backButton.type = 'button';
  backButton.hidden = true;
  var title = el('div', '', 'Поиск: ' + query);
  title.id = 'vsk-title';
  var closeButton = el('button', '', '×');
  closeButton.id = 'vsk-close';
  closeButton.type = 'button';
  header.appendChild(backButton);
  header.appendChild(title);
  header.appendChild(closeButton);

  var body = el('div');
  body.id = 'vsk-body';
  var status = el('div');
  status.id = 'vsk-status';
  status.hidden = true;

  overlay.appendChild(header);
  overlay.appendChild(body);
  overlay.appendChild(status);
  document.body.appendChild(overlay);

  var searchData = null;
  var stack = [];

  function apiUrl(path, params) {
    var qs = '';
    if (params) {
      var parts = [];
      Object.keys(params).forEach(function (key) {
        if (params[key] !== undefined && params[key] !== null) {
          parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(params[key]));
        }
      });
      if (parts.length) qs = '?' + parts.join('&');
    }
    return path + qs;
  }

  function apiGet(path, params) {
    return fetch(apiUrl(path, params), {
      credentials: 'same-origin',
      headers: {'Accept': 'application/json'}
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.text();
    }).then(function (text) {
      return text ? JSON.parse(text) : {};
    });
  }

  function apiPost(path, payload) {
    return fetch(apiUrl(path), {
      method: 'POST',
      credentials: 'same-origin',
      headers: {'Content-Type': 'application/json', 'Accept': 'application/json'},
      body: JSON.stringify(payload)
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.text();
    });
  }

  function setStatus(message) {
    status.textContent = message || '';
    status.hidden = !message;
  }

  function showState(message, isError) {
    body.innerHTML = '';
    var node = el('div', 'vsk-state' + (isError ? ' vsk-error' : ''), message);
    body.appendChild(node);
  }

  function displayTitle(item) {
    return item.title || item.name || 'Без названия';
  }

  function subtitleOf(item) {
    var parts = [];
    if (item.artist) parts.push(item.artist);
    if (item.album) parts.push(item.album);
    if (!parts.length) {
      var type = String(item.type || '').toLowerCase();
      if (type === 'webradio') parts.push('Веб-радио');
      else if (type === 'playlist') parts.push('Плейлист');
      else if (type === 'album') parts.push('Альбом');
      else if (type === 'artist') parts.push('Исполнитель');
      else if (type === 'folder' || !type) parts.push('Папка');
    }
    return parts.join(' · ');
  }

  function isFolder(item) {
    var type = String(item.type || '').toLowerCase();
    return !type || type === 'folder' || type === 'album' || type === 'artist'
      || type === 'genre' || type === 'category' || type === 'playlist';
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

  function makeArt(item) {
    var box = el('div', 'vsk-art');
    var placeholder = el('span', '', isFolder(item) ? '▸' : '♪');
    box.appendChild(placeholder);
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
    if (duration && !isFolder(item)) button.appendChild(el('span', 'vsk-dur', duration));

    button.addEventListener('click', function () {
      setStatus('');
      if (!item.uri) {
        setStatus('У элемента нет ссылки');
        return;
      }
      if (isFolder(item)) {
        openFolder(item);
      } else {
        playItem(item);
      }
    });
    return button;
  }

  function renderSections(data) {
    body.innerHTML = '';
    var sections = normalizeSections(data);
    var total = 0;
    sections.forEach(function (section) {
      var items = Array.isArray(section.items) ? section.items.filter(Boolean) : [];
      if (!items.length) return;
      total += items.length;
      var block = el('div', 'vsk-section');
      if (section.title) block.appendChild(el('div', 'vsk-section-title', section.title));
      items.forEach(function (item) {
        block.appendChild(makeItem(item));
      });
      body.appendChild(block);
    });
    if (!total) showState('Ничего не найдено');
  }

  function renderCurrent() {
    setStatus('');
    if (!stack.length) {
      title.textContent = 'Поиск: ' + query;
      backButton.hidden = true;
      if (!searchData) {
        showState('Ищу…');
        return;
      }
      renderSections(searchData);
      return;
    }
    var entry = stack[stack.length - 1];
    title.textContent = entry.title || 'Раздел';
    backButton.hidden = false;
    if (entry.error) {
      showState('Не удалось открыть раздел: ' + entry.error, true);
    } else if (!entry.data) {
      showState('Загружаю…');
    } else {
      renderSections(entry.data);
    }
  }

  function openFolder(item) {
    var entry = {uri: item.uri, title: displayTitle(item), data: null, error: null};
    stack.push(entry);
    renderCurrent();
    apiGet('/api/v1/browse', {uri: item.uri}).then(function (data) {
      entry.data = data;
      if (stack[stack.length - 1] === entry) renderCurrent();
    }).catch(function (error) {
      entry.error = error && error.message ? error.message : String(error);
      if (stack[stack.length - 1] === entry) renderCurrent();
    });
  }

  function playItem(item) {
    setStatus('Запускаю…');
    apiPost('/api/v1/replaceAndPlay', {
      item: item,
      list: [item],
      index: 0
    }).then(function () {
      closeOverlay(true);
    }).catch(function (error) {
      setStatus('Не удалось запустить: ' + (error && error.message ? error.message : error));
    });
  }

  function closeOverlay(played) {
    if (uiScaleStyle) uiScaleStyle.disabled = false;
    bridge(false);
    try {
      if (window.VolumioBrowser && window.VolumioBrowser.onVoiceOverlayClosed) {
        window.VolumioBrowser.onVoiceOverlayClosed(!!played);
      }
    } catch (e) {}
    document.documentElement.style.overflow = previousOverflow;
    overlay.remove();
    style.remove();
    window.__volumioVoiceSearchClose = null;
  }

  backButton.addEventListener('click', function () {
    if (!stack.length) return;
    stack.pop();
    renderCurrent();
  });
  closeButton.addEventListener('click', function () { closeOverlay(false); });
  window.__volumioVoiceSearchClose = closeOverlay;

  bridge(true);
  renderCurrent();
  apiGet('/api/v1/search', {query: query}).then(function (data) {
    searchData = data;
    renderCurrent();
  }).catch(function (error) {
    showState('Не удалось выполнить поиск: ' + (error && error.message ? error.message : error), true);
  });
})();
