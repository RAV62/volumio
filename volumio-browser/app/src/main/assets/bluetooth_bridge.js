(function () {
  if (window.__volumioBrowserBluetoothBridge) {
    return;
  }
  window.__volumioBrowserBluetoothBridge = true;

  var ENDPOINT = 'music_service/bluetooth-audio';
  var socket = null;
  var lastState = null;
  var statusTimer = null;
  var requestTimer = null;
  var waitAttempts = 0;

  function nativeCall(name, arg) {
    try {
      var bridge = window.VolumioBrowserBluetoothNative;
      if (bridge && typeof bridge[name] === 'function') {
        bridge[name](arg);
      }
    } catch (e) {}
  }

  function reportState(state) {
    lastState = state;
    nativeCall('onState', JSON.stringify(state));
  }

  function reportUnavailable() {
    reportState({ available: false });
  }

  function requestState() {
    if (!socket || !socket.connected) {
      return;
    }
    socket.emit('callMethod', {
      endpoint: ENDPOINT,
      method: 'getAppState',
      data: {}
    });
  }

  function onStateEvent(state) {
    if (state && typeof state === 'object') {
      reportState(state);
    }
  }

  function attachSocket(candidate) {
    if (!candidate || typeof candidate.on !== 'function') {
      return false;
    }
    if (candidate === socket) {
      return true;
    }
    if (socket) {
      try { socket.off('pushBluetoothAudioState', onStateEvent); } catch (e) {}
    }
    socket = candidate;
    socket.on('pushBluetoothAudioState', onStateEvent);
    socket.on('connect', requestState);
    if (socket.connected) {
      requestState();
    }
    return true;
  }

  function refreshSocket() {
    if (window.socket && window.socket !== socket) {
      attachSocket(window.socket);
    }
    if (socket && socket.connected) {
      requestState();
    } else if (lastState && lastState.available) {
      reportUnavailable();
    }
  }

  function toggleInput() {
    refreshSocket();
    if (!socket || !socket.connected) {
      nativeCall('onError', 'Нет соединения с Volumio');
      nativeCall('onBusy', false);
      return;
    }
    nativeCall('onBusy', true);
    var method = lastState && (lastState.supportsToggle || lastState.lastTarget)
      ? 'appToggleBluetooth' : 'appToggleInput';
    socket.emit('callMethod', {
      endpoint: ENDPOINT,
      method: method,
      data: {}
    });
    setTimeout(function () {
      nativeCall('onBusy', false);
    }, 15000);
  }

  function switchTarget() {
    refreshSocket();
    if (!socket || !socket.connected) {
      nativeCall('onError', 'Нет соединения с Volumio');
      nativeCall('onBusy', false);
      return;
    }
    if (!lastState || !lastState.supportsTargetSwitch) {
      nativeCall('onError', 'Обновите плагин Bluetooth Audio');
      nativeCall('onBusy', false);
      return;
    }
    nativeCall('onBusy', true);
    socket.emit('callMethod', {
      endpoint: ENDPOINT,
      method: 'appSwitchBluetoothTarget',
      data: {}
    });
    setTimeout(function () {
      nativeCall('onBusy', false);
    }, 8000);
  }

  function startTimerForPluginCheck() {
    if (statusTimer) {
      clearTimeout(statusTimer);
    }
    statusTimer = setTimeout(function () {
      if (!lastState) {
        reportUnavailable();
      }
    }, 3000);
    if (requestTimer) {
      clearInterval(requestTimer);
    }
    requestTimer = setInterval(refreshSocket, 15000);
  }

  function startFallbackSocket(ioFactory) {
    var fallback = ioFactory(window.location.origin, {
      reconnection: true,
      transports: ['websocket', 'polling']
    });
    fallback.on('pushToastMessage', function (message) {
      if (message && message.type === 'error') {
        requestState();
      }
    });
    attachSocket(fallback);
  }

  function loadSocketIo() {
    if (typeof window.io === 'function') {
      startFallbackSocket(window.io);
      return;
    }
    var script = document.createElement('script');
    script.src = '/socket.io/socket.io.js';
    script.onload = function () {
      if (typeof window.io === 'function') {
        startFallbackSocket(window.io);
      } else {
        reportUnavailable();
      }
    };
    script.onerror = function () {
      reportUnavailable();
    };
    (document.head || document.documentElement).appendChild(script);
  }

  function waitForUiSocket() {
    // Prefer the connection already used by the Volumio WebUI. It knows the
    // right host/port and survives the UI's own host fallback logic.
    if (attachSocket(window.socket)) {
      startTimerForPluginCheck();
      return;
    }
    waitAttempts++;
    if (waitAttempts < 80) {
      setTimeout(waitForUiSocket, 100);
      return;
    }
    // Some UI builds create the socket later or not at all. Fall back to the
    // official Socket.IO client served by the same host.
    loadSocketIo();
    startTimerForPluginCheck();
  }

  window.VolumioBrowserBluetooth = {
    toggle: toggleInput,
    switchTarget: switchTarget,
    refresh: refreshSocket,
    socket: null
  };
  waitForUiSocket();
})();
