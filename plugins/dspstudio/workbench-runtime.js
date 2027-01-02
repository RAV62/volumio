'use strict';

// Read-only metering plus two deliberately small, live controls for the
// Workbench.  Scheme edits and switching still go exclusively through the
// Python scheme-apply bridge.  This module talks to CamillaDSP's own loopback
// websocket: mute is an in-memory mixer parameter; a test is a temporary
// SignalGenerator configuration owned by a separate restoring watchdog.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { CamillaChannel } = require('./camilla-ws.js');

const POLL_MS = 300;
const RETRY_MS = 900;
const TEST_DURATION_MS = 2200;
const TEST_LEVEL_DBFS = -40;
const MATRIX_NAME = 'dspstudio_matrix';
// CamillaDSP's built-in Main fader ramps every volume change.  Its default
// ramp is 400 ms; stopping and starting the service resets that ramp, so a
// switch waits for silence to finish and for the statefile to retain it.
const FADE_SILENCE_DB = -150;
const FADE_RAMP_MS = 500;
const FADE_PERSIST_MS = 1150;
const FADE_RETRY_MS = 200;

function runtimeError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function same(a, b) { return stable(a) === stable(b); }
function covers(expected, actual) {
  if (expected === null) return actual === null;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length
    && expected.every((value, index) => covers(value, actual[index]));
  if (expected && typeof expected === 'object') return actual && typeof actual === 'object'
    && !Array.isArray(actual) && Object.keys(expected).every((key) => Object.prototype.hasOwnProperty.call(actual, key) && covers(expected[key], actual[key]));
  return expected === actual;
}

class WorkbenchRuntime {
  constructor(options) {
    const settings = options || {};
    this.host = settings.host || '127.0.0.1';
    this.port = Number(settings.port) || 1234;
    this.activeConfigPath = settings.activeConfigPath || '';
    this.watchdogPath = settings.watchdogPath || path.join(__dirname, 'camilla-test-watchdog.js');
    this.testDurationMs = Number(settings.testDurationMs) || TEST_DURATION_MS;
    this.fadeRampMs = Number.isFinite(settings.fadeRampMs) ? Math.max(0, settings.fadeRampMs) : FADE_RAMP_MS;
    this.fadePersistMs = Number.isFinite(settings.fadePersistMs) ? Math.max(0, settings.fadePersistMs) : FADE_PERSIST_MS;
    this.log = typeof settings.log === 'function' ? settings.log : function () {};
    this.channel = settings.channel || new CamillaChannel({
      socketOptions: { host: this.host, port: this.port, connectTimeoutMs: 1200 }, commandTimeoutMs: 1300,
    });
    this._stopped = false;
    this._timer = null;
    this._chain = Promise.resolve();
    this._connected = false;
    this._state = '';
    this._error = null;
    this._config = null;
    this._levels = null;
    this._sampleAt = 0;
    this._measuredRate = null;
    this._outputMap = [];
    this._test = null;
    this.channel.on('disconnected', (error) => {
      this._connected = false;
      this._error = String((error && error.message) || error || 'CamillaDSP disconnected');
    });
  }

  _wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // A separate fader would avoid touching the Main volume, but the generated
  // schemes define no Aux Volume filter.  Main exists in every CamillaDSP
  // configuration and is what makes the transition a real sample ramp rather
  // than a sequence of abrupt mixer updates.  The previous value is restored
  // by the caller; this is not a replacement for the per-lane mutes.
  async _beginFade(persistMs) {
    if (this._test) throw runtimeError('TEST_ACTIVE', 'finish the signal test before fading');
    if (this._stopped) throw runtimeError('CAMILLA_UNAVAILABLE', 'runtime is stopping');
    const faders = await this.channel.command('GetFaders');
    const main = Array.isArray(faders) ? faders[0] : faders && Array.isArray(faders.faders) ? faders.faders[0] : null;
    const volume = Number(main && main.volume);
    if (!main || !Number.isFinite(volume) || volume < FADE_SILENCE_DB || volume > 50) {
      throw runtimeError('FADER_UNAVAILABLE', 'CamillaDSP did not expose the Main fader');
    }
    await this.channel.command('SetFaderVolume', [0, FADE_SILENCE_DB]);
    await this._wait(this.fadeRampMs + Math.max(0, persistMs || 0));
    this._connected = true;
    this._error = null;
    return { volume };
  }

  async _restoreFade(fade) {
    if (!fade || !Number.isFinite(fade.volume)) throw runtimeError('FADER_UNAVAILABLE', 'there is no saved Main fader value');
    let lastError = null;
    // After scheme-apply the old process is gone and the new one may still be
    // opening its devices.  A fader command reconnects lazily; retry only the
    // restore so the switch itself is never repeated.
    for (let attempt = 0; attempt < 25; attempt += 1) {
      try {
        await this.channel.command('SetFaderVolume', [0, fade.volume]);
        await this._wait(this.fadeRampMs);
        this._connected = true;
        this._error = null;
        return;
      } catch (error) {
        lastError = error;
        await this._wait(FADE_RETRY_MS);
      }
    }
    throw runtimeError('FADE_RESTORE_FAILED', `CamillaDSP did not accept the volume restore: ${(lastError && lastError.message) || lastError || 'unknown error'}`);
  }

  // Called by the server around a scheme switch.  The public methods use the
  // runtime queue so metering and a live control cannot interleave commands.
  async beginSchemeFade() {
    return this._enqueue(() => this._beginFade(this.fadePersistMs));
  }

  async finishSchemeFade(fade) {
    return this._enqueue(() => this._restoreFade(fade));
  }

  // Fade the Main fader to silence, run one small live change, then restore
  // it.  A failure restores audio before the original error is reported.
  async _fadeAround(change) {
    const fade = await this._beginFade(0);
    let failure = null;
    let result;
    try {
      result = await change();
    } catch (error) {
      failure = error;
    }
    try {
      await this._restoreFade(fade);
    } catch (error) {
      this.log('error', `runtime fade restore: ${(error && error.message) || error}`);
      if (!failure) failure = error;
    }
    if (failure) throw failure;
    return result;
  }

  _enqueue(task) {
    const next = this._chain.then(task, task);
    this._chain = next.catch(() => {});
    return next;
  }

  start() {
    if (this._stopped) return;
    this._schedule(0);
  }

  _schedule(delay) {
    if (this._stopped) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => {
      this._timer = null;
      this._runSample().catch((error) => this.log('debug', `runtime sample: ${(error && error.message) || error}`));
    }, delay);
    if (this._timer.unref) this._timer.unref();
  }

  async _runSample() {
    try {
      // The watchdog has a separate connection, so while a test is running we
      // only read levels/states and never issue a competing GetConfigJson.
      const job = this._test;
      if (!job) await this._enqueue(() => this._sample());
      else if (!job.ending) await this._enqueue(() => this._sampleLevels());
    } finally { this._schedule(this._connected ? POLL_MS : RETRY_MS); }
  }

  async _sampleLevels() {
    const job = this._test;
    if (!job || job.ending) return;
    this._levels = await this.channel.command('GetSignalLevels');
    this._sampleAt = Date.now();
    const state = await this.channel.command('GetState');
    if (this._test === job) this._state = String(state || '');
  }

  async _sample() {
    if (this._stopped) return;
    try {
      if (!this.channel.socket || !this.channel.socket.connected) await this.channel.connect();
      if (!this._connected) {
        // More responsive bars without changing anything persistent.  Some
        // CamillaDSP versions return no value here, which is harmless.
        try { await this.channel.command('SetUpdateInterval', 200); } catch (_) { /* metering still works */ }
      }
      const [state, raw, levels] = await Promise.all([
        this.channel.command('GetState'), this.channel.command('GetConfigJson'), this.channel.command('GetSignalLevels'),
      ]);
      let measuredRate = null;
      try { measuredRate = Number(await this.channel.command('GetCaptureRate')); } catch (_) { /* optional in older builds */ }
      let config;
      try { config = JSON.parse(raw); } catch (_) { throw new Error('CamillaDSP returned an unreadable configuration'); }
      if (!config || typeof config !== 'object') throw new Error('CamillaDSP returned no configuration');
      this._state = String(state || '');
      this._config = config;
      this._levels = levels && typeof levels === 'object' ? levels : null;
      this._measuredRate = Number.isFinite(measuredRate) && measuredRate > 0 ? measuredRate : null;
      this._sampleAt = Date.now();
      this._connected = true;
      this._error = null;
      this._outputMap = this._readOutputMap();
    } catch (error) {
      this._connected = false;
      this._state = '';
      this._error = String((error && error.message) || error || 'CamillaDSP did not answer');
      throw error;
    }
  }

  // active.yml is generated by DSP Studio itself.  Its physical-channel comments
  // are the only place that records the user's logical-output permutation for
  // the active profile; the live CamillaDSP mixer addresses physical outputs.
  _readOutputMap() {
    if (!this.activeConfigPath) return [];
    try {
      const text = fs.readFileSync(this.activeConfigPath, 'utf8');
      const result = [];
      const pattern = /^\s*#\s*physical channel\s+(\d+).*?<-\s*logical output\s+(\d+)\s*;/gm;
      let match;
      while ((match = pattern.exec(text))) {
        const physical = Number(match[1]); const logical = Number(match[2]);
        if (physical >= 1 && physical <= 64 && logical >= 1 && logical <= 64) result[logical] = physical;
      }
      return result;
    } catch (_) { return []; }
  }

  _matrix(config) {
    const mixer = config && config.mixers && config.mixers[MATRIX_NAME];
    return mixer && Array.isArray(mixer.mapping) && mixer.channels ? mixer : null;
  }

  _physical(logical) {
    const physical = this._outputMap[logical];
    return Number.isInteger(physical) ? physical : null;
  }

  _entry(config, physical) {
    const mixer = this._matrix(config);
    if (!mixer || !physical) return null;
    return mixer.mapping.find((item) => item && item.dest === physical - 1) || null;
  }
  _routedOutputs(config = this._config) {
    return Object.keys(this._outputMap).map(Number)
      .filter((logical) => Number.isInteger(logical) && logical > 0 && this._entry(config, this._physical(logical)))
      .sort((a, b) => a - b);
  }

  _bypassNodes(config) {
    const nodes = [];
    const pipeline = config && Array.isArray(config.pipeline) ? config.pipeline : [];
    const perSection = new Map();
    pipeline.forEach((step, pipelineIndex) => {
      let name = '';
      let section = '';
      let kind = '';
      let index = 0;
      if (step && step.type === 'Processor' && typeof step.name === 'string') {
        name = step.name;
        if (/^dsp_out\d+_compressor$/.test(name)) section = 'compressor';
      } else if (step && step.type === 'Filter' && Array.isArray(step.names) && step.names.length === 1) {
        name = String(step.names[0] || '');
        let match = /^dsp_out(\d+)_f(\d+)_(peaking|lowshelf|highshelf|highpass|lowpass|linkwitz_riley_highpass|linkwitz_riley_lowpass|butterworth_highpass|butterworth_lowpass)$/.exec(name);
        if (match) {
          kind = match[3];
          // Every high/low-pass family is a crossover band. Bypassing one lets
          // the full-range programme through that output, which can destroy a
          // tweeter; it is never an ordinary EQ toggle.
          section = /^(?:(?:linkwitz_riley|butterworth)_)?(?:highpass|lowpass)$/.test(kind) ? 'range' : 'eq';
        } else if (/^dsp_out\d+_(delay|gain|polarity)$/.test(name)) {
          const tail = /_(delay|gain|polarity)$/.exec(name);
          kind = tail[1];
          section = kind;
        }
      }
      if (!section) return; // Limiters, the input mixer and unknown steps are not bypassable here.
      const output = Number(/^dsp_out(\d+)_/.exec(name)[1]);
      const physical = this._physical(output);
      if (!physical) return;
      const countKey = output + ':' + section;
      index = perSection.get(countKey) || 0;
      perSection.set(countKey, index + 1);
      nodes.push({
        name, output, physical, section, kind, index,
        bypassed: step.bypassed === true, pipeline_index: pipelineIndex,
      });
    });
    return nodes;
  }

  _remaining() {
    if (!this._test) return null;
    return Math.max(0, this._test.stopAt - Date.now());
  }

  snapshot() {
    const outputs = [];
    const levels = this._levels || {};
    const mixer = this._matrix(this._config);
    for (const logical of this._routedOutputs()) {
      const physical = this._physical(logical);
      const entry = this._entry(this._config, physical);
      if (!entry) continue;
      const at = physical - 1;
      outputs.push({
        logical, physical, mute: entry.mute === true,
        enabled: Array.isArray(entry.sources) && entry.sources.length > 0,
        rms: Array.isArray(levels.playback_rms) && Number.isFinite(levels.playback_rms[at]) ? levels.playback_rms[at] : null,
        peak: Array.isArray(levels.playback_peak) && Number.isFinite(levels.playback_peak[at]) ? levels.playback_peak[at] : null,
      });
    }
    const devices = (this._config && this._config.devices) || {};
    const captureDevice = devices.capture || {};
    const captureIsTest = String(captureDevice.type || '').toLowerCase() === 'signalgenerator';
    const configuredRate = Number(devices.capture_samplerate || captureDevice.samplerate || devices.samplerate);
    const captureLevels = (key) => Array.isArray(levels[key]) ? levels[key].filter((value) => Number.isFinite(value)) : [];
    const capture = {
      test: captureIsTest,
      channels: Number(captureDevice.channels) || 2,
      format: captureIsTest ? '' : String(captureDevice.format || devices.capture_format || ''),
      rate: Number.isFinite(configuredRate) && configuredRate > 0 ? configuredRate : null,
      measured_rate: Number.isFinite(this._measuredRate) && this._measuredRate > 0 ? this._measuredRate : null,
      rms: captureLevels('capture_rms'), peak: captureLevels('capture_peak'),
    };
    const playbackDevice = devices.playback || {};
    const outputRate = Number(devices.samplerate || playbackDevice.samplerate);
    const output = {
      rate: Number.isFinite(outputRate) && outputRate > 0 ? outputRate : null,
      channels: Number(playbackDevice.channels) > 0 ? Number(playbackDevice.channels) : null,
      format: String(playbackDevice.format || devices.format || ''),
    };
    const inputs = [];
    for (const [lane, channel] of [['L', 0], ['R', 1]]) {
      let total = 0; let muted = 0;
      if (mixer) {
        for (const mapping of mixer.mapping) {
          if (!mapping || !Array.isArray(mapping.sources)) continue;
          for (const source of mapping.sources) {
            if (!source || source.channel !== channel) continue;
            total += 1;
            if (source.mute === true) muted += 1;
          }
        }
      }
      // Only a lane that is actually routed somewhere has anything to mute.
      if (total > 0) inputs.push({ lane, channel, muted: muted === total });
    }
    const test = this._test ? {
      kind: this._test.target.kind, ...(this._test.target.kind === 'input' ? { input: this._test.target.input } : {}),
      ...(this._test.target.kind === 'output' ? { output: this._test.target.output } : {}),
      outputs: this._test.outputs.slice(), remaining_ms: this._remaining(), duration_ms: this.testDurationMs, level_dbfs: TEST_LEVEL_DBFS, stopping: Boolean(this._test.stopping || this._test.ending),
    } : null;
    return {
      connected: this._connected, state: this._state, error: this._connected ? null : this._error,
      inputs, outputs, capture, output, test,
      bypass_nodes: this._connected ? this._bypassNodes(this._config) : [], updated_at: this._sampleAt,
    };
  }

  async _setInputMute(lane, mute) {
    if (this._test) throw runtimeError('TEST_ACTIVE', 'finish the signal test before changing mute');
    if (!this._connected) throw runtimeError('CAMILLA_UNAVAILABLE', 'CamillaDSP is not connected');
    const raw = await this.channel.command('GetConfigJson');
    const config = JSON.parse(raw);
    this._config = config;
    this._outputMap = this._readOutputMap();
    const mixer = this._matrix(config);
    const channel = lane === 'L' ? 0 : lane === 'R' ? 1 : -1;
    if (!mixer || channel < 0) throw runtimeError('INVALID_REQUEST', 'invalid input');
    let changed = 0;
    // There is no capture-channel mute in CamillaDSP. Each mixer source can
    // be muted independently, so mute every contribution of this input lane.
    // Other lanes keep playing, including both lanes of a summed output.
    for (let mappingIndex = 0; mappingIndex < mixer.mapping.length; mappingIndex += 1) {
      const mapping = mixer.mapping[mappingIndex];
      if (!mapping || !Array.isArray(mapping.sources)) continue;
      for (let sourceIndex = 0; sourceIndex < mapping.sources.length; sourceIndex += 1) {
        const source = mapping.sources[sourceIndex];
        if (!source || source.channel !== channel) continue;
        const pointer = `/mixers/${MATRIX_NAME}/mapping/${mappingIndex}/sources/${sourceIndex}/mute`;
        await this.channel.command('SetConfigValue', [pointer, mute]);
        source.mute = mute;
        changed += 1;
      }
    }
    if (!changed) throw runtimeError('INVALID_REQUEST', 'this input is not routed to any output');
    this._sampleAt = Date.now();
    return this.snapshot();
  }

  async setInputMute(lane, mute) {
    if (lane !== 'L' && lane !== 'R') throw runtimeError('INVALID_REQUEST', 'invalid input');
    if (typeof mute !== 'boolean') throw runtimeError('INVALID_REQUEST', 'mute must be true or false');
    return this._enqueue(() => this._setInputMute(lane, mute));
  }

  async _setOutputMute(logical, mute) {
    if (this._test) throw runtimeError('TEST_ACTIVE', 'finish the signal test before changing mute');
    if (!this._connected) throw runtimeError('CAMILLA_UNAVAILABLE', 'CamillaDSP is not connected');
    const raw = await this.channel.command('GetConfigJson');
    const config = JSON.parse(raw);
    this._config = config;
    this._outputMap = this._readOutputMap();
    const mixer = this._matrix(config);
    const physical = this._physical(logical);
    const entry = this._entry(config, physical);
    const mappingIndex = mixer && entry ? mixer.mapping.indexOf(entry) : -1;
    if (!mixer || mappingIndex < 0) throw runtimeError('INVALID_REQUEST', 'this output is not routed');
    const pointer = `/mixers/${MATRIX_NAME}/mapping/${mappingIndex}/mute`;
    await this.channel.command('SetConfigValue', [pointer, mute]);
    entry.mute = mute;
    this._sampleAt = Date.now();
    return this.snapshot();
  }

  async setOutputMute(logical, mute) {
    if (!Number.isInteger(logical) || logical < 1 || logical > 64) throw runtimeError('INVALID_REQUEST', 'invalid output');
    if (typeof mute !== 'boolean') throw runtimeError('INVALID_REQUEST', 'mute must be true or false');
    return this._enqueue(() => this._setOutputMute(logical, mute));
  }

  // Live bypass changes only the running pipeline in CamillaDSP's memory. It
  // never writes a scheme or the active.yml; applying another scheme discards
  // the temporary state. Limiters intentionally have no addressable control.
  async setBypass(name, bypass, options) {
    if (typeof name !== 'string' || !name) throw runtimeError('INVALID_REQUEST', 'invalid DSP stage');
    if (typeof bypass !== 'boolean') throw runtimeError('INVALID_REQUEST', 'bypass must be true or false');
    const confirmed = Boolean(options && options.crossover_acknowledged === true);
    if (this._test) throw runtimeError('TEST_ACTIVE', 'finish the signal test before changing bypass');
    if (!this._connected) throw runtimeError('CAMILLA_UNAVAILABLE', 'CamillaDSP is not connected');
    return this._enqueue(async () => {
      const raw = await this.channel.command('GetConfigJson');
      const config = JSON.parse(raw);
      const pipeline = config && Array.isArray(config.pipeline) ? config.pipeline : [];
      const index = pipeline.findIndex((step) => step && (
        (step.type === 'Processor' && step.name === name)
        || (step.type === 'Filter' && Array.isArray(step.names) && step.names.length === 1 && step.names[0] === name)
      ));
      const node = index >= 0 ? this._bypassNodes(config).find((item) => item.name === name) : null;
      if (index < 0 || !node || node.pipeline_index !== index) {
        throw runtimeError('BYPASS_NODE_NOT_FOUND', 'this DSP stage is not active in the running pipeline');
      }
      // Only actually removing a crossover from processing needs the separate
      // acknowledgement. Restoring processing stays a one-click safe change.
      if (bypass === true && node.bypassed !== true && node.section === 'range' && !confirmed) {
        throw runtimeError('CROSSOVER_BYPASS_CONFIRMATION_REQUIRED', 'bypassing a crossover requires explicit confirmation');
      }
      return this._fadeAround(async () => {
        await this.channel.command('SetConfigValue', [`/pipeline/${index}/bypassed`, bypass]);
        pipeline[index].bypassed = bypass;
        this._config = config;
        this._sampleAt = Date.now();
        return this.snapshot();
      });
    });
  }

  _testTarget(target) {
    const spec = target || { kind: 'all' };
    if (spec.kind === 'input') {
      if (spec.input !== 'L' && spec.input !== 'R') throw runtimeError('INVALID_REQUEST', 'invalid input');
      return { kind: 'input', input: spec.input };
    }
    if (spec.kind === 'output') {
      const output = Number(spec.output);
      if (!Number.isInteger(output) || output < 1 || output > 64) throw runtimeError('INVALID_REQUEST', 'invalid output');
      return { kind: 'output', output };
    }
    if (spec.kind === 'all') return { kind: 'all' };
    throw runtimeError('INVALID_REQUEST', 'invalid test target');
  }

  _testConfiguration(original, target) {
    const config = JSON.parse(original);
    const mixer = this._matrix(config);
    if (!mixer) throw runtimeError('INVALID_REQUEST', 'the active configuration has no DSP Studio mixer');
    const originalCapture = config.devices && config.devices.capture;
    if (!config.devices || !originalCapture) throw runtimeError('INVALID_REQUEST', 'the active configuration has no capture device');
    // Every physical destination must be present: muting only the entries that
    // exist would leave an unlisted channel unmuted by CamillaDSP's defaults.
    for (let dest = 0; dest < mixer.channels.out; dest += 1) {
      if (!mixer.mapping.some((item) => item && item.dest === dest)) throw runtimeError('INVALID_REQUEST', 'the active mixer does not describe every output');
    }
    const title = typeof config.title === 'string' ? config.title : '';
    config.title = title + ' · DSP Studio signal test';
    config.description = 'Temporary signal test. DSP Studio restores the previous active configuration automatically.';
    config.devices.capture = { type: 'SignalGenerator', channels: 2, signal: { type: 'WhiteNoise', level: TEST_LEVEL_DBFS } };
    let enabled = 0;
    const kind = target ? target.kind : 'all';
    const laneChannel = target && target.kind === 'input' ? (target.input === 'L' ? 0 : 1) : -1;
    const physical = target && target.kind === 'output' ? this._physical(target.output) : null;
    config.mixers[MATRIX_NAME].mapping = mixer.mapping.map((item) => {
      if (!item) return item;
      const routed = Array.isArray(item.sources) && item.sources.length > 0;
      let active = routed && !item.mute;
      if (kind === 'input') active = routed && !item.mute && item.sources.some((source) => source && source.channel === laneChannel);
      if (kind === 'output') active = routed && physical !== null && item.dest === physical - 1;
      if (!active) return Object.assign({}, item, { mute: true, sources: [] });
      enabled += 1;
      return Object.assign({}, item, { mute: false, sources: [{ channel: 0, gain: 0, inverted: false, mute: false }] });
    });
    if (!enabled) {
      const message = kind === 'input' ? 'this input is not routed to an enabled output' : kind === 'output' ? 'this output is not enabled' : 'the active configuration has no enabled outputs';
      throw runtimeError('INVALID_REQUEST', message);
    }
    return config;
  }

  async _startTest(target) {
    if (this._test) throw runtimeError('TEST_BUSY', 'a signal test is already running');
    if (!this._connected) throw runtimeError('CAMILLA_UNAVAILABLE', 'CamillaDSP is not connected');
    let config;
    try {
      config = await this.channel.command('GetConfigJson');
    } catch (error) { throw runtimeError('CAMILLA_UNAVAILABLE', String((error && error.message) || error)); }
    const original = config;
    let base;
    try { base = JSON.parse(config); } catch (_) { throw runtimeError('CAMILLA_UNAVAILABLE', 'CamillaDSP returned an unreadable configuration'); }
    this._config = base;
    this._outputMap = this._readOutputMap();
    const outputs = [];
    const requested = target.kind === 'output' ? target.output : null;
    for (const logical of this._routedOutputs(base)) {
      const physical = this._physical(logical);
      const entry = this._entry(base, physical);
      if (!entry || !Array.isArray(entry.sources) || !entry.sources.length) continue;
      if (target.kind === 'output' && logical !== requested) continue;
      if (target.kind === 'input' && (entry.mute || !entry.sources.some((source) => source && source.channel === (target.input === 'L' ? 0 : 1)))) continue;
      if (target.kind === 'all' && entry.mute) continue;
      outputs.push(logical);
    }
    if (!outputs.length) throw runtimeError('INVALID_REQUEST', target.kind === 'input' ? 'this input is not routed to an enabled output' : target.kind === 'output' ? 'this output is not enabled' : 'the active configuration has no enabled outputs');
    const testConfig = this._testConfiguration(config, target);
    const testJson = JSON.stringify(testConfig);
    if (same(base, testConfig)) throw runtimeError('INVALID_REQUEST', 'could not prepare the test configuration');
    const child = spawn(process.execPath, [this.watchdogPath], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let armed = false;
    let stderr = '';
    let stdout = '';
    let onArmedData;
    const armedPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('signal-test watchdog did not arm')), 1500);
      child.stdout.setEncoding('utf8');
      onArmedData = (chunk) => {
        stdout += chunk;
        let at;
        while ((at = stdout.indexOf('\n')) >= 0) {
          const line = stdout.slice(0, at); stdout = stdout.slice(at + 1);
          let message; try { message = JSON.parse(line); } catch (_) { continue; }
          if (message.event === 'armed' && !armed) { armed = true; clearTimeout(timer); resolve(); }
        }
      };
      child.stdout.on('data', onArmedData);
      child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-1600); });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => { if (!armed) { clearTimeout(timer); reject(new Error(`signal-test watchdog exited before arming (${code}) ${stderr}`)); } });
    });
    // The initial deadline also covers applying/settling the test.  It is
    // shortened after the parent confirms the normalized active test config.
    const hardLimitMs = this.testDurationMs + 2500;
    child.stdin.write(JSON.stringify({ host: this.host, port: this.port, original, test: testJson, hardLimitMs }) + '\n');
    try { await armedPromise; } catch (error) {
      try { child.kill(); } catch (_) {}
      throw runtimeError('TEST_RESTORE_FAILED', String((error && error.message) || error));
    }
    if (onArmedData) child.stdout.removeListener('data', onArmedData);
    const job = { target, outputs, original, test: testJson, child, stopping: null, stopAt: Date.now() + this.testDurationMs, timer: null };
    this._test = job;
    try {
      await this.channel.command('SetConfigJson', testJson);
      // CamillaDSP acknowledges before applying.  Find the normalized active
      // copy, tell the watchdog exactly what to restore it from, and only then
      // start the audible test countdown.
      let normalized = null;
      let currentState = '';
      const deadline = Date.now() + 1800;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        const raw = await this.channel.command('GetConfigJson');
        let current;
        try { current = JSON.parse(raw); } catch (_) { continue; }
        if (!same(base, current) && covers(testConfig, current)) {
          normalized = { raw, config: current };
          currentState = String(await this.channel.command('GetState') || '');
          break;
        }
      }
      if (!normalized) {
        await this._finishWatchdog(job, 'not-applied').catch(() => {});
        this._test = null; this._connected = false;
        throw runtimeError('CAMILLA_COMMAND_FAILED', 'CamillaDSP did not apply the signal-test configuration');
      }
      job.test = normalized.raw;
      this._config = normalized.config;
      this._levels = null;
      this._connected = true; this._error = null;
      this._state = currentState;
      try {
        job.child.stdin.write(JSON.stringify({ event: 'confirm', test: job.test, hardLimitMs: this.testDurationMs + 1800 }) + '\n');
      } catch (_) {}
      const runningDeadline = Date.now() + 1600;
      let signalSeen = false;
      while (!signalSeen && this._state !== 'Running' && Date.now() < runningDeadline) {
        await new Promise((resolve) => setTimeout(resolve, 80));
        this._levels = await this.channel.command('GetSignalLevels');
        this._sampleAt = Date.now();
        this._state = String(await this.channel.command('GetState') || '');
        const rms = this._levels && Array.isArray(this._levels.playback_rms) ? this._levels.playback_rms : [];
        if (job.outputs.some((logical) => { const level = rms[this._physical(logical) - 1]; return Number.isFinite(level) && level > -100; })) signalSeen = true;
      }
      if (!signalSeen && this._state !== 'Running') {
        await this._finishWatchdog(job, 'not-running').catch(() => {});
        this._test = null; this._connected = false; this._state = '';
        throw runtimeError('CAMILLA_COMMAND_FAILED', 'CamillaDSP did not start the signal test');
      }
      job.stopAt = Date.now() + this.testDurationMs;
      try {
        job.child.stdin.write(JSON.stringify({ event: 'confirm', test: job.test, hardLimitMs: this.testDurationMs + 1800 }) + '\n');
      } catch (_) {}
      job.timer = setTimeout(() => { this.stopTest('timer').catch((error) => this.log('warning', `signal test auto-stop: ${(error && error.message) || error}`)); }, this.testDurationMs);
    } catch (error) {
      if (this._test !== job) throw error;
      if (job.timer) clearTimeout(job.timer);
      // The watchdog must inspect the active config itself: a rejected command
      // may still have been queued.  It will not write unless the test is live.
      await this._finishWatchdog(job, 'apply-failed').catch(() => {});
      this._test = null;
      throw error.code ? error : runtimeError('CAMILLA_COMMAND_FAILED', String((error && error.message) || error));
    }
    return this.snapshot();
  }

  async startTest(target) {
    const requested = this._testTarget(target);
    return this._enqueue(() => this._startTest(requested));
  }

  _finishWatchdog(job, reason) {
    if (job.stopping) return job.stopping;
    job.stopping = new Promise((resolve, reject) => {
      let output = ''; let stderr = '';
      let settled = false;
      const finish = (error) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        try { job.child.kill('SIGKILL'); } catch (_) {}
        finish(runtimeError('TEST_RESTORE_FAILED', 'the signal test did not confirm restoration in time'));
      }, 5500);
      job.child.stdout.setEncoding('utf8');
      job.child.stdout.on('data', (chunk) => {
        output += chunk;
        let at;
        while ((at = output.indexOf('\n')) >= 0) {
          const line = output.slice(0, at); output = output.slice(at + 1);
          let message; try { message = JSON.parse(line); } catch (_) { continue; }
          if (message.event !== 'finished') continue;
          if (message.code === 'restored' || message.code === 'already-original') finish(null);
          else if (message.code === 'changed-externally') finish(runtimeError('TEST_RESTORE_CONFLICT', 'the active configuration was changed by another client; it was not overwritten'));
          else finish(runtimeError('TEST_RESTORE_FAILED', message.message || 'could not restore the original configuration'));
        }
      });
      job.child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-1600); });
      job.child.once('error', (error) => finish(runtimeError('TEST_RESTORE_FAILED', error.message)));
      job.child.once('exit', (code) => { if (!settled) finish(runtimeError('TEST_RESTORE_FAILED', `restoring process exited (${code}) ${stderr}`)); });
      try { job.child.stdin.write('stop\n'); job.child.stdin.end(); } catch (error) { finish(runtimeError('TEST_RESTORE_FAILED', error.message)); }
    });
    return job.stopping;
  }

  async _stopTest(reason) {
    const job = this._test;
    if (!job) return this.snapshot();
    clearTimeout(job.timer);
    let failure = null;
    try { await this._finishWatchdog(job, reason); } catch (error) { failure = error; }
    this._test = null;
    this._connected = false; this._state = ''; this._levels = null;
    // Let the next queued sample confirm the restored configuration.
    if (failure) {
      this._error = failure.message;
      throw runtimeError(failure.code || 'TEST_RESTORE_FAILED', failure.message || 'could not restore the original configuration');
    }
    return this.snapshot();
  }

  stopTest(reason) {
    if (this._test) this._test.ending = true;
    return this._enqueue(() => this._stopTest(reason || 'requested'));
  }

  async stop() {
    if (this._stopped) return;
    this._stopped = true;
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    try {
      await this._enqueue(async () => {
        if (this._test) { try { await this._stopTest('shutdown'); } catch (error) { this.log('warning', `runtime restore on shutdown: ${(error && error.message) || error}`); } }
        try { this.channel.close(); } catch (_) {}
        this._connected = false;
      });
    } catch (_) {}
  }
}

module.exports = { WorkbenchRuntime, TEST_DURATION_MS, TEST_LEVEL_DBFS, MATRIX_NAME, stable };
