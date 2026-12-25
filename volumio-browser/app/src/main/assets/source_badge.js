(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
    return;
  }
  if (!root || !root.document) {
    return;
  }
  if (root.__volumioSourceBadgeLoaded) {
    return;
  }
  root.__volumioSourceBadgeLoaded = true;
  root.__volumioSourceBadge = api;
  api.start(root);
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';

  var LOGO_ZVUK = 'data:image/png;base64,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';
  var LOGO_YANDEX = 'data:image/png;base64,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';
  var ICON_RADIO = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M3.24 6.15C2.51 6.43 2 7.17 2 8v12c0 1.1.89 2 2 2h16c1.11 0 2-.9 2-2V8c0-1.11-.89-2-2-2H8.3l8.26-3.34L15.88 1 3.24 6.15zM7 20c-1.66 0-3-1.34-3-3s1.34-3 3-3 3 1.34 3 3-1.34 3-3 3zm13-8h-2v-2h-2v2H4V8h16v4z"/></svg>';
  var ICON_USB = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M15 7v4h1v2h-3V5h2l-3-4-3 4h2v8H8v-2.07c.7-.37 1.2-1.1 1.2-1.93 0-1.21-.99-2.2-2.2-2.2S4.8 7.79 4.8 9c0 .83.5 1.56 1.2 1.93V13c0 1.1.89 2 2 2h3v3.05c-.71.37-1.2 1.1-1.2 1.95 0 1.22.99 2.2 2.2 2.2s2.2-.98 2.2-2.2c0-.85-.49-1.58-1.2-1.95V15h3c1.1 0 2-.9 2-2v-2h1V7h-4z"/></svg>';

  var SOURCE_CONFIG = {
    zvuk: {
      label: 'Звук',
      title: 'Источник: Звук',
      kind: 'image',
      content: LOGO_ZVUK
    },
    yandex: {
      label: 'Яндекс Музыка',
      title: 'Источник: Яндекс Музыка',
      kind: 'image',
      content: LOGO_YANDEX
    },
    radio: {
      label: 'Радио',
      title: 'Источник: Радио',
      kind: 'svg',
      content: ICON_RADIO
    },
    usb: {
      label: 'USB',
      title: 'Источник: USB',
      kind: 'svg',
      content: ICON_USB
    }
  };

  var STYLE_ID = 'vb-source-badge-style';
  var BADGE_CLASS = 'vb-source-badge';
  var INFO_FALLBACK_CLASS = 'vb-source-info-fallback';
  // Volumio sends an intermediate stop state while the next track is opening.
  // It can temporarily have no title/URI and no format fields at all. Keep the
  // last painted values across that short hand-off instead of blinking.
  var SOURCE_GRACE_MS = 3000;
  var INFO_GRACE_MS = 3000;
  var CSS = [
    '#trackInfo-samplerate > .vb-source-badge{display:inline-flex;align-items:center;justify-content:center;height:18px;min-width:18px;margin:0 10px 0 0;vertical-align:middle;line-height:0;color:rgba(255,255,255,.9);pointer-events:none;user-select:none;}',
    '#trackInfo-samplerate > .vb-source-badge > img{display:block;width:auto;height:18px;max-width:22px;margin:0;object-fit:contain;pointer-events:none;}',
    '#trackInfo-samplerate > .vb-source-badge > svg{display:block;width:17px;height:17px;margin:0;overflow:visible;pointer-events:none;}',
    '#trackInfo-samplerate.mini > .vb-source-badge{height:15px;min-width:15px;margin-right:7px;}',
    '#trackInfo-samplerate.mini > .vb-source-badge > img{height:15px;max-width:18px;}',
    '#trackInfo-samplerate.mini > .vb-source-badge > svg{width:14px;height:14px;}',
    '#trackInfo-samplerate > .vb-source-info-fallback{display:inline;white-space:nowrap;}'
  ].join('\n');

  function lower(value) {
    return String(value == null ? '' : value).toLowerCase().trim();
  }

  function isUsb(value) {
    var s = lower(value);
    if (!s) {
      return false;
    }
    return /^(?:usb:|usb\/|\/mnt\/usb(?:\/|$)|file:\/\/\/mnt\/usb(?:\/|$))/.test(s)
      || /(?:^|\/)mnt\/usb(?:\/|$)/.test(s);
  }

  function classify(state) {
    if (!state || typeof state !== 'object') {
      return null;
    }
    var service = lower(state.service);
    var uri = String(state.uri || '');
    var title = String(state.title || state.name || '').trim();
    if (!title && !uri) {
      return null;
    }

    var haystack = lower(uri);
    try {
      haystack += ' ' + decodeURIComponent(uri).toLowerCase();
    } catch (ignore) {}

    if (service === 'yandex_music'
        || /yandex_music/.test(haystack)
        || /(?:^|[./_-])yandex\.(?:net|ru|com)(?=[/:?#&]|$)/.test(haystack)
        || /music\.yandex\./.test(haystack)) {
      return 'yandex';
    }

    if (service === 'zvuk'
        || service === 'sberzvuk'
        || /(?:^|[./_-])zvuk\.(?:com|ru|net|io)(?=[/:?#&]|$)/.test(haystack)
        || /\/zvuk-(?:radio|book)(?:[/?#]|$)/.test(haystack)) {
      return 'zvuk';
    }

    if (service === 'webradio'
        || service === 'radio-for-me'
        || service === 'radio_for_me'
        || state.stream === true
        || state.isStreaming === true
        || lower(state.trackType) === 'webradio') {
      return 'radio';
    }

    if (service === 'usb' || isUsb(uri)) {
      return 'usb';
    }

    return null;
  }

  function hasTrackIdentity(state) {
    return !!(state
      && ((String(state.title || state.name || '').trim()) || String(state.uri || '')));
  }

  // Resolve the badge during metadata hand-offs. A known source wins at once;
  // an empty identity keeps the previous source for a short grace period. A
  // different non-empty source (including an unknown one) is never masked.
  function resolveSource(memory, state, now) {
    var source = classify(state);
    if (source) {
      memory.source = source;
      memory.sourceAt = now;
      return source;
    }
    if (!hasTrackIdentity(state) && memory.source
        && now - memory.sourceAt <= SOURCE_GRACE_MS) {
      return memory.source;
    }
    memory.source = null;
    memory.sourceAt = 0;
    return null;
  }

  // Preserve the last non-empty format readout only while Angular is between
  // states. Once real text returns it replaces the fallback immediately.
  function resolveInfo(memory, text, now) {
    if (text) {
      memory.info = text;
      memory.infoEmptyAt = 0;
      return '';
    }
    if (!memory.info) {
      return '';
    }
    if (!memory.infoEmptyAt) {
      memory.infoEmptyAt = now;
    }
    if (now - memory.infoEmptyAt <= INFO_GRACE_MS) {
      return memory.info;
    }
    memory.info = '';
    memory.infoEmptyAt = 0;
    return '';
  }

  function readState(row, win) {
    try {
      var angular = win.angular;
      if (!angular || typeof angular.element !== 'function') {
        return null;
      }
      var scope = angular.element(row).scope();
      while (scope) {
        var info = scope.trackInfo;
        var playerService = info && info.playerService;
        if (!playerService && scope.playerService) {
          playerService = scope.playerService;
        }
        if (playerService && playerService.state && typeof playerService.state === 'object') {
          return playerService.state;
        }
        scope = scope.$parent;
      }
      var injector = angular.element(win.document.body).injector();
      var service = injector && injector.get('playerService');
      if (service && service.state && typeof service.state === 'object') {
        return service.state;
      }
    } catch (ignore) {}
    return null;
  }

  function ensureStyle(doc) {
    if (doc.getElementById(STYLE_ID)) {
      return;
    }
    var style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (doc.head || doc.documentElement).appendChild(style);
  }

  function makeBadge(doc, source) {
    var config = SOURCE_CONFIG[source];
    var badge = doc.createElement('span');
    badge.className = BADGE_CLASS + ' ' + BADGE_CLASS + '--' + source;
    badge.id = 'vb-source-badge';
    badge.setAttribute('data-vb-source', source);
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', config.title);
    badge.title = config.title;

    if (config.kind === 'image') {
      var image = doc.createElement('img');
      image.alt = '';
      image.draggable = false;
      image.src = config.content;
      badge.appendChild(image);
    } else {
      badge.innerHTML = config.content;
    }
    return badge;
  }

  function removeBadges(row) {
    for (var i = row.children.length - 1; i >= 0; i--) {
      var child = row.children[i];
      if (child && child.id === 'vb-source-badge') {
        row.removeChild(child);
      } else if (child && child.classList && child.classList.contains(BADGE_CLASS)) {
        row.removeChild(child);
      }
    }
  }

  function readInfoText(row) {
    var text = '';
    for (var i = 0; i < row.children.length; i++) {
      var child = row.children[i];
      if (!child) {
        continue;
      }
      if (child.id === 'vb-source-badge'
          || (child.classList && (child.classList.contains(BADGE_CLASS)
            || child.classList.contains(INFO_FALLBACK_CLASS)))) {
        continue;
      }
      var part = String(child.textContent || '').replace(/\s+/g, ' ').trim();
      if (part) {
        text += (text ? ' ' : '') + part;
      }
    }
    return text;
  }

  function removeInfoFallback(row) {
    var nodes = row.querySelectorAll(':scope > .' + INFO_FALLBACK_CLASS);
    for (var i = nodes.length - 1; i >= 0; i--) {
      if (nodes[i].parentNode === row) {
        row.removeChild(nodes[i]);
      }
    }
  }

  function renderInfoFallback(row, text) {
    var existing = row.querySelector(':scope > .' + INFO_FALLBACK_CLASS);
    if (!existing) {
      existing = row.ownerDocument.createElement('span');
      existing.className = INFO_FALLBACK_CLASS;
      existing.setAttribute('aria-hidden', 'true');
      row.appendChild(existing);
    }
    if (existing.textContent !== text) {
      existing.textContent = text;
    }
  }

  function renderBadge(row, source) {
    var existing = row.querySelector(':scope > #vb-source-badge');
    if (!existing) {
      removeBadges(row);
    }
    if (!source) {
      removeBadges(row);
      return;
    }
    if (existing && existing.getAttribute('data-vb-source') === source) {
      return;
    }
    if (existing) {
      row.removeChild(existing);
    }
    var badge = makeBadge(row.ownerDocument, source);
    row.insertBefore(badge, row.firstChild);
  }

  var testOverride = null;
  var memory = {source: null, sourceAt: 0, info: '', infoEmptyAt: 0};

  function refresh(doc) {
    var row = doc.getElementById('trackInfo-samplerate');
    if (!row) {
      return;
    }
    if (testOverride !== null) {
      ensureStyle(doc);
      renderBadge(row, testOverride);
      return;
    }
    var state = readState(row, doc.defaultView || (typeof window !== 'undefined' ? window : null));
    if (!state) {
      return;
    }
    var now = Date.now();
    renderBadge(row, resolveSource(memory, state, now));

    // An explicit stop/pause with metadata present keeps its native readout.
    // Only the temporary empty readout is bridged with the previous text.
    var info = resolveInfo(memory, readInfoText(row), now);
    if (info) {
      renderInfoFallback(row, info);
    } else {
      removeInfoFallback(row);
    }
  }

  function start(win) {
    if (!win || !win.document || !win.document.body) {
      return api;
    }
    var doc = win.document;
    ensureStyle(doc);
    refresh(doc);

    var scheduled = false;
    function schedule() {
      if (scheduled) {
        return;
      }
      scheduled = true;
      var run = function () {
        scheduled = false;
        ensureStyle(doc);
        refresh(doc);
      };
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(run);
      } else {
        win.setTimeout(run, 16);
      }
    }

    if (typeof win.MutationObserver === 'function') {
      var observer = new win.MutationObserver(function () {
        // Refresh synchronously in the microtask so a framework rerender never
        // paints a frame without the badge or format line. schedule() remains
        // as a second pass for changes outside the observed subtree.
        ensureStyle(doc);
        refresh(doc);
        schedule();
      });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
    win.setInterval(function () {
      ensureStyle(doc);
      refresh(doc);
    }, 700);
    win.addEventListener('hashchange', schedule);
    win.addEventListener('popstate', schedule);
    return api;
  }

  var api = {
    classify: classify,
    isUsb: isUsb,
    start: start,
    sourceConfig: SOURCE_CONFIG,
    _test: {
      resolveSource: resolveSource,
      resolveInfo: resolveInfo,
      resetMemory: function () {
        memory = {source: null, sourceAt: 0, info: '', infoEmptyAt: 0};
      },
      refresh: function (win) {
        testOverride = null;
        ensureStyle(win.document);
        refresh(win.document);
      },
      render: function (win, source) {
        testOverride = source || null;
        ensureStyle(win.document);
        var row = win.document.getElementById('trackInfo-samplerate');
        if (row) {
          renderBadge(row, source);
        }
      }
    }
  };
  return api;
});
