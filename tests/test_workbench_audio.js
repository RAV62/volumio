'use strict';

// Playback and service controls are tested without any real sound hardware.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WorkbenchServer } = require('../plugins/dspstudio/workbench-server.js');
const { VolumioPlayback } = require('../plugins/dspstudio/playback-control.js');
const { AudioControl } = require('../plugins/dspstudio/audio-control.js');
const { EventEmitter } = require('node:events');

test('audio control: restarts the fixed CamillaDSP unit with direct passwordless sudo', async () => {
  const calls = [];
  const spawn = (file, args) => {
    calls.push({ file, args });
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  };
  const control = new AudioControl({ spawn, execPath: '/usr/bin/sudo' });
  assert.deepEqual(await control.restartAudio(), { ok: true, action: 'restartAudio' });
  assert.deepEqual(calls, [{ file: '/usr/bin/sudo', args: ['-n', 'systemctl', 'restart', 'camilladsp.service'] }]);
});

test('audio control: reports a failed restart with its stderr and releases the in-flight lock', async () => {
  let attempts = 0;
  const spawn = () => {
    attempts++;
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      child.stderr.emit('data', 'unit is missing');
      child.emit('close', 5, null);
    });
    return child;
  };
  const control = new AudioControl({ spawn, timeoutMs: 1000 });
  await assert.rejects(() => control.restartAudio(), (error) => error.code === 'AUDIO_RESTART_FAILED' && /exit 5.*unit is missing/.test(error.message));
  await assert.rejects(() => control.restartAudio(), (error) => error.code === 'AUDIO_RESTART_FAILED');
  assert.equal(attempts, 2);
});

function plugin() {
  return {
    config: { workbench_pin: '4826', pin_initialized: true, pin_mode: 'manual', ui_lang: 'ru' },
    _ensureConfig() {}, _saveConfig() {}, _log() {}, _pushUI() {}, _lang() { return 'ru'; },
    _errorText(error) { return (error && error.message) || 'error'; },
  };
}

async function request(server, method, route, body, options) {
  const settings = options || {};
  const headers = Object.assign({ Accept: 'application/json' }, settings.cookie ? { Cookie: settings.cookie } : {});
  if (settings.csrf) headers['X-DSPStudio-CSRF'] = settings.csrf;
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; headers.Origin = `http://127.0.0.1:${server.port}`; }
  const response = await fetch(`http://127.0.0.1:${server.port}${route}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, headers: response.headers, json: JSON.parse(text) };
}

test('workbench audio: playback and service restart require a paired session and CSRF', async (t) => {
  let toggles = 0; let restarts = 0; let stopped = null;
  const playback = {
    state: { status: 'play', playing: true, title: 'Test tone', artist: 'DSP Studio', service: 'mpd' },
    async getState() { return this.state; },
    async toggle() {
      toggles++;
      this.state = Object.assign({}, this.state, { status: 'pause', playing: false });
      return this.state;
    },
  };
  const audioControl = { async restartAudio() { restarts++; } };
  const server = new WorkbenchServer(plugin(), {
    host: '127.0.0.1', port: 0, playback, audioControl, restartReconnectMs: 0,
  });
  await server.start();
  t.after(() => server.stop());
  server.runtime = {
    async stopTest(reason) { stopped = reason; },
    snapshot() { return { connected: true }; },
    async stop() {},
  };

  assert.equal((await request(server, 'GET', '/api/playback')).status, 401);
  assert.equal((await request(server, 'POST', '/api/audio/restart', {})).status, 401);
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const cookie = paired.headers.get('set-cookie').split(';')[0]; const csrf = paired.json.csrf_token;
  const state = await request(server, 'GET', '/api/playback', undefined, { cookie });
  assert.equal(state.status, 200);
  assert.deepEqual(state.json.playback, playback.state);
  assert.equal((await request(server, 'POST', '/api/playback/toggle', {}, { cookie })).status, 403);
  const toggled = await request(server, 'POST', '/api/playback/toggle', {}, { cookie, csrf });
  assert.equal(toggled.status, 200); assert.equal(toggled.json.playback.playing, false); assert.equal(toggles, 1);
  assert.equal((await request(server, 'POST', '/api/audio/restart', {}, { cookie })).status, 403);
  const restarted = await request(server, 'POST', '/api/audio/restart', {}, { cookie, csrf });
  assert.equal(restarted.status, 200);
  assert.deepEqual(restarted.json, { ok: true, restarted: true, runtime_connected: true, playback_paused: false, playback_resumed: false });
  assert.equal(restarts, 1); assert.equal(stopped, 'restart', 'a test tone is disarmed before the service restart');
});

test('workbench audio: restart during playback pauses MPD, restarts CamillaDSP, then resumes it', async (t) => {
  const events = [];
  const playback = {
    state: { status: 'play', playing: true, title: 'Track', artist: 'Artist', service: 'mpd' },
    async getState() { return this.state; },
    async toggle() {
      const playing = !this.state.playing;
      events.push(playing ? 'play' : 'pause');
      this.state = Object.assign({}, this.state, { status: playing ? 'play' : 'pause', playing });
      return this.state;
    },
  };
  const audioControl = { async restartAudio() { events.push('restart'); } };
  const server = new WorkbenchServer(plugin(), {
    host: '127.0.0.1', port: 0, playback, audioControl, restartReconnectMs: 0,
  });
  await server.start();
  t.after(() => server.stop());
  server.runtime = { snapshot() { return { connected: true }; }, async stopTest() {}, async stop() {} };
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const cookie = paired.headers.get('set-cookie').split(';')[0]; const csrf = paired.json.csrf_token;
  const restarted = await request(server, 'POST', '/api/audio/restart', {}, { cookie, csrf });
  assert.equal(restarted.status, 200);
  assert.deepEqual(restarted.json, { ok: true, restarted: true, runtime_connected: true, playback_paused: true, playback_resumed: true });
  assert.deepEqual(events, ['pause', 'restart', 'play']);
  assert.equal(playback.state.playing, true, 'the same playing state is restored after the engine is back');
});

test('workbench audio: a failed resume is reported without hiding the successful service restart', async (t) => {
  let calls = 0;
  const playback = {
    state: { status: 'play', playing: true, title: 'Track', artist: 'Artist', service: 'mpd' },
    async getState() { return this.state; },
    async toggle() {
      calls++;
      if (calls === 1) { this.state = Object.assign({}, this.state, { status: 'pause', playing: false }); return this.state; }
      throw Object.assign(new Error('player unavailable'), { code: 'PLAYBACK_UNAVAILABLE' });
    },
  };
  const server = new WorkbenchServer(plugin(), {
    host: '127.0.0.1', port: 0, playback, audioControl: { async restartAudio() {} }, restartReconnectMs: 0,
  });
  await server.start();
  t.after(() => server.stop());
  server.runtime = { snapshot() { return { connected: true }; }, async stopTest() {}, async stop() {} };
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const cookie = paired.headers.get('set-cookie').split(';')[0]; const csrf = paired.json.csrf_token;
  const restarted = await request(server, 'POST', '/api/audio/restart', {}, { cookie, csrf });
  assert.equal(restarted.status, 200);
  assert.equal(restarted.json.restarted, true);
  assert.equal(restarted.json.playback_paused, true);
  assert.equal(restarted.json.playback_resumed, false);
  assert.equal(calls, 2);
});

test('workbench audio: Volumio Playback uses only the fixed local commands and returns clean metadata', async (t) => {
  let state = { status: 'play', title: '  Track' + String.fromCharCode(0) + ' name  ', artist: 'Artist', service: 'mpd' };
  const paths = [];
  const api = http.createServer((req, res) => {
    paths.push(req.url);
    if (req.url === '/api/v1/getState') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(state));
      return;
    }
    if (req.url === '/api/v1/commands/?cmd=toggle') {
      state = { status: 'pause', title: 'Next', artist: '', service: 'mpd' };
      res.end('{"response":"toggled"}');
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => api.close(resolve)));
  const playback = new VolumioPlayback({ port: api.address().port });
  const first = await playback.getState();
  assert.deepEqual(first, { status: 'play', playing: true, title: 'Track name', artist: 'Artist', service: 'mpd' });
  const next = await playback.toggle();
  assert.deepEqual(next, { status: 'pause', playing: false, title: 'Next', artist: '', service: 'mpd' });
  assert.deepEqual(paths, ['/api/v1/getState', '/api/v1/commands/?cmd=toggle', '/api/v1/getState']);
});

test('workbench audio: an absent Volumio player reports an explicit playback error', async () => {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const playback = new VolumioPlayback({ port, timeoutMs: 500 });
  await assert.rejects(() => playback.getState(), (error) => error.code === 'PLAYBACK_UNAVAILABLE');
});
