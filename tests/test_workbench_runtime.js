'use strict';

// Runtime control tests use a tiny in-memory Camilla websocket. No real
// CamillaDSP process, watchdog or audio device is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { WorkbenchRuntime, MATRIX_NAME, TEST_LEVEL_DBFS } = require('../plugins/dspstudio/workbench-runtime.js');

function fixture() {
  return {
    devices: { capture: { type: 'Alsa', channels: 2, format: 'S32LE', samplerate: 48000 }, playback: { type: 'Alsa', channels: 3 } },
    mixers: {
      [MATRIX_NAME]: {
        channels: { in: 2, out: 3 },
        mapping: [
          { dest: 0, mute: false, sources: [{ channel: 0, gain: -6, inverted: false, mute: null }, { channel: 1, gain: 0, inverted: true, mute: true }] },
          { dest: 1, mute: false, sources: [{ channel: 1, gain: -3, inverted: false }] },
          { dest: 2, mute: true, sources: [] },
        ],
      },
    },
  };
}

class FakeChannel extends EventEmitter {
  constructor(config) {
    super();
    this.config = JSON.parse(JSON.stringify(config));
    this.pointers = [];
    this.faders = [{ volume: 0, mute: false }, { volume: -6, mute: false }];
    this.faderWrites = [];
    this.events = [];
    this.socket = { connected: true };
  }

  async command(name, payload) {
    if (name === 'GetConfigJson') return JSON.stringify(this.config);
    if (name === 'GetFaders') return this.faders.map((fader) => ({ ...fader }));
    if (name === 'SetFaderVolume') {
      if (this.failFaderRestore && payload[1] !== -150) throw new Error('simulated fader restore failure');
      this.faders[payload[0]].volume = payload[1];
      this.faderWrites.push(payload.slice());
      this.events.push(['fader', payload[1]]);
      return 'OK';
    }
    if (name === 'SetConfigValue') {
      if (this.failNextConfig) {
        this.failNextConfig = false;
        throw new Error('simulated config write failure');
      }
      this.pointers.push(payload);
      this.events.push(['config', payload[0], payload[1]]);
      const parts = payload[0].split('/');
      if (parts[1] === 'pipeline') {
        assert.equal(parts[3], 'bypassed');
        this.config.pipeline[Number(parts[2])].bypassed = payload[1];
        return 'OK';
      }
      assert.equal(parts[2], MATRIX_NAME);
      if (parts.length === 6) {
        assert.equal(parts[5], 'mute');
        this.config.mixers[MATRIX_NAME].mapping[Number(parts[4])].mute = payload[1];
      }
      else {
        assert.equal(parts[5], 'sources');
        assert.equal(parts[7], 'mute');
        this.config.mixers[MATRIX_NAME].mapping[Number(parts[4])].sources[Number(parts[6])].mute = payload[1];
      }
      return 'OK';
    }
    throw new Error('unexpected command: ' + name);
  }
}

function runtime() {
  const channel = new FakeChannel(fixture());
  const instance = new WorkbenchRuntime({ channel, fadeRampMs: 0, fadePersistMs: 0 });
  instance._connected = true;
  instance._outputMap = [null, 1, 2, 3];
  instance._readOutputMap = () => [null, 1, 2, 3];
  instance._config = JSON.parse(JSON.stringify(channel.config));
  return { instance, channel };
}

test('workbench runtime: left and right input mutes reach every mixer source for that lane only', async () => {
  const { instance, channel } = runtime();
  const initial = instance.snapshot();
  assert.deepEqual(initial.inputs.map((item) => [item.lane, item.muted]), [['L', false], ['R', false]]);

  let state = await instance.setInputMute('L', true);
  assert.deepEqual(channel.pointers, [[`/mixers/${MATRIX_NAME}/mapping/0/sources/0/mute`, true]]);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[0].sources[0].mute, true);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[0].sources[1].mute, true);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[1].sources[0].mute, undefined);
  assert.deepEqual(state.inputs.map((item) => [item.lane, item.muted]), [['L', true], ['R', false]]);

  state = await instance.setInputMute('R', false);
  assert.deepEqual(channel.pointers.slice(1), [
    [`/mixers/${MATRIX_NAME}/mapping/0/sources/1/mute`, false],
    [`/mixers/${MATRIX_NAME}/mapping/1/sources/0/mute`, false],
  ]);
  assert.deepEqual(state.inputs.map((item) => [item.lane, item.muted]), [['L', true], ['R', false]]);

  await instance.setInputMute('L', false);
  state = await instance.setInputMute('R', true);
  assert.deepEqual(state.inputs.map((item) => [item.lane, item.muted]), [['L', false], ['R', true]]);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[0].mute, false);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[2].mute, true);
});

test('workbench runtime: a lane with no routed sources is not offered and cannot be toggled', async () => {
  const { instance, channel } = runtime();
  channel.config.mixers[MATRIX_NAME].mapping.forEach((mapping) => { mapping.sources = []; });
  instance._config = channel.config;
  assert.deepEqual(instance.snapshot().inputs.map((item) => item.lane), []);
  await assert.rejects(() => instance.setInputMute('L', true), (error) => error.code === 'INVALID_REQUEST');
  await assert.rejects(() => instance.setInputMute('X', true), (error) => error.code === 'INVALID_REQUEST');
  await assert.rejects(() => instance.setInputMute('L', 1), (error) => error.code === 'INVALID_REQUEST');
  assert.equal(channel.pointers.length, 0);
});

test('workbench runtime: every routed output has a meter and the snapshot reports negotiated output format', () => {
  const { instance } = runtime();
  instance._config.devices.samplerate = 48000;
  instance._config.devices.playback = { type: 'Alsa', channels: 8, format: 'S24_3_LE', device: 'hw:CARD=U7,DEV=0' };
  instance._measuredRate = 47999.7;
  instance._levels = {
    playback_rms: [-20, -23, -26, -29, -32, -35, -38, -41],
    playback_peak: [-10, -13, -16, -19, -22, -25, -28, -31],
    capture_rms: [-18, -19], capture_peak: [-8, -9],
  };
  const state = instance.snapshot();
  assert.deepEqual(state.output, { rate: 48000, channels: 8, format: 'S24_3_LE' });
  assert.deepEqual(state.outputs.map((item) => [item.logical, item.rms, item.peak]), [
    [1, -20, -10], [2, -23, -13], [3, -26, -16],
  ]);
  assert.deepEqual(state.outputs.map((item) => item.enabled), [true, true, false],
    'a configured but silent output still reports its meter row instead of disappearing');
  // Physical playback channel 8 must receive the eighth meter sample, not a capture value.
  instance._routedOutputs = () => [8];
  instance._physical = () => 8;
  instance._config.mixers[MATRIX_NAME].mapping[2] = { dest: 7, mute: false, sources: [{ channel: 0, gain: 0, inverted: false, mute: false }] };
  const eighth = instance.snapshot().outputs[0];
  assert.deepEqual([eighth.logical, eighth.physical, eighth.rms, eighth.peak], [8, 8, -41, -31]);
});

test('workbench runtime: the test signal feeds every enabled output from the same source', () => {
  const { instance } = runtime();
  const original = JSON.stringify(instance.channel.config);
  const config = instance._testConfiguration(original);
  assert.equal(JSON.stringify(instance.channel.config), original, 'preparing the test never mutates the original');
  assert.equal(config.title, ' · DSP Studio signal test');
  assert.deepEqual(config.devices.capture, {
    type: 'SignalGenerator', channels: 2, signal: { type: 'WhiteNoise', level: TEST_LEVEL_DBFS },
  });
  const mapping = config.mixers[MATRIX_NAME].mapping;
  assert.deepEqual(mapping[0].sources, [{ channel: 0, gain: 0, inverted: false, mute: false }]);
  assert.equal(mapping[0].mute, false);
  // Both outputs must receive channel 0 white noise, even if one originally
  // carried only the right lane; a disabled output receives nothing.
  assert.deepEqual(mapping[1].sources, [{ channel: 0, gain: 0, inverted: false, mute: false }]);
  assert.equal(mapping[1].mute, false);
  assert.deepEqual(mapping[2].sources, []);
  assert.equal(mapping[2].mute, true);
});

test('workbench runtime: test preparation refuses a configuration with no enabled outputs', () => {
  const { instance, channel } = runtime();
  channel.config.mixers[MATRIX_NAME].mapping.forEach((mapping) => { mapping.mute = true; mapping.sources = []; });
  assert.throws(() => instance._testConfiguration(JSON.stringify(channel.config)), (error) => error.code === 'INVALID_REQUEST' && /no enabled outputs/.test(error.message));
});

test('workbench runtime: output Mute changes only that live mixer mapping and survives snapshot', async () => {
  const { instance, channel } = runtime();
  let state = await instance.setOutputMute(2, true);
  assert.deepEqual(channel.pointers, [[`/mixers/${MATRIX_NAME}/mapping/1/mute`, true]]);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[1].mute, true);
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[0].mute, false, 'other output stays unmuted');
  assert.equal(channel.config.mixers[MATRIX_NAME].mapping[1].sources[0].mute, undefined, 'source mute is untouched');
  assert.deepEqual(state.outputs.filter((item) => item.logical === 2).map((item) => item.mute), [true]);
  state = await instance.setOutputMute(2, false);
  assert.equal(state.outputs.find((item) => item.logical === 2).mute, false);
  await assert.rejects(() => instance.setOutputMute(4, true), (error) => error.code === 'INVALID_REQUEST');
  await assert.rejects(() => instance.setOutputMute(9, true), (error) => error.code === 'INVALID_REQUEST');
  await assert.rejects(() => instance.setOutputMute(2, 1), (error) => error.code === 'INVALID_REQUEST');
  instance._test = { target: { kind: 'output', output: 1 } };
  await assert.rejects(() => instance.setOutputMute(2, true), (error) => error.code === 'TEST_ACTIVE');
});

test('workbench runtime: a test can target one input or one output without enabling the others', () => {
  const { instance, channel } = runtime();
  const original = JSON.stringify(channel.config);
  const fromLeft = instance._testConfiguration(original, { kind: 'input', input: 'L' }).mixers[MATRIX_NAME].mapping;
  assert.equal(fromLeft[0].sources[0].channel, 0);
  assert.equal(fromLeft[0].mute, false);
  assert.deepEqual(fromLeft[1].sources, [], 'right-only output is excluded from a left-input test');
  assert.equal(fromLeft[1].mute, true);
  const fromRight = instance._testConfiguration(original, { kind: 'input', input: 'R' }).mixers[MATRIX_NAME].mapping;
  assert.equal(fromRight[0].sources[0].channel, 0, 'the right input also receives the generator and becomes channel zero');
  assert.equal(fromRight[0].mute, false);
  assert.equal(fromRight[1].mute, false);
  channel.config.mixers[MATRIX_NAME].mapping[1].mute = true;
  const oneOutput = instance._testConfiguration(JSON.stringify(channel.config), { kind: 'output', output: 2 }).mixers[MATRIX_NAME].mapping;
  assert.equal(oneOutput[0].mute, true);
  assert.deepEqual(oneOutput[0].sources, []);
  assert.equal(oneOutput[1].mute, false, 'testing an output temporarily bypasses its own output mute');
  assert.deepEqual(oneOutput[1].sources, [{ channel: 0, gain: 0, inverted: false, mute: false }]);
  assert.equal(oneOutput[2].mute, true);
  assert.throws(() => instance._testConfiguration(original, { kind: 'output', output: 3 }), (error) => error.code === 'INVALID_REQUEST' && /not enabled/.test(error.message));
  channel.config.mixers[MATRIX_NAME].mapping[0].mute = true;
  assert.throws(() => instance._testConfiguration(JSON.stringify(channel.config), { kind: 'input', input: 'L' }), (error) => error.code === 'INVALID_REQUEST' && /not routed/.test(error.message));
  assert.throws(() => instance._testTarget({ kind: 'input', input: 'X' }), (error) => error.code === 'INVALID_REQUEST');
  assert.equal(instance._testTarget({ kind: 'output', output: 9 }).output, 9);
  assert.throws(() => instance._testTarget({ kind: 'output', output: 65 }), (error) => error.code === 'INVALID_REQUEST');
  assert.throws(() => instance._testTarget({ kind: 'nonsense' }), (error) => error.code === 'INVALID_REQUEST');
});

test('workbench runtime: bypass targets one active filter, gain, polarity or compressor and never the limiter', async () => {
  const { instance, channel } = runtime();
  channel.faders[0].volume = -21.5;
  channel.config.pipeline = [
    { type: 'Filter', channels: [0], names: ['dsp_out1_f1_peaking'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_f1_linkwitz_riley_lowpass'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_delay'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_gain'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_polarity'], bypassed: false },
    { type: 'Processor', name: 'dsp_out1_compressor', bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_limiter'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_f1_peaking', 'dsp_out1_gain'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_f2_highpass'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_f3_butterworth_highpass'], bypassed: false },
    { type: 'Filter', channels: [0], names: ['dsp_out1_f4_lowshelf'], bypassed: false },
  ];
  instance._config = JSON.parse(JSON.stringify(channel.config));
  let state = instance.snapshot();
  assert.deepEqual(state.bypass_nodes.map((node) => [node.name, node.section, node.kind, node.index]), [
    ['dsp_out1_f1_peaking', 'eq', 'peaking', 0],
    ['dsp_out1_f1_linkwitz_riley_lowpass', 'range', 'linkwitz_riley_lowpass', 0],
    ['dsp_out1_delay', 'delay', 'delay', 0],
    ['dsp_out1_gain', 'gain', 'gain', 0],
    ['dsp_out1_polarity', 'polarity', 'polarity', 0],
    ['dsp_out1_compressor', 'compressor', '', 0],
    ['dsp_out1_f2_highpass', 'range', 'highpass', 1],
    ['dsp_out1_f3_butterworth_highpass', 'range', 'butterworth_highpass', 2],
    ['dsp_out1_f4_lowshelf', 'eq', 'lowshelf', 1],
  ]);
  assert.ok(!state.bypass_nodes.some((node) => node.name.includes('limiter')));
  assert.equal(channel.faderWrites.length, 0, 'a read-only snapshot must not touch the fader');
  state = await instance.setBypass('dsp_out1_f1_peaking', true);
  assert.deepEqual(channel.pointers, [['/pipeline/0/bypassed', true]]);
  assert.deepEqual(channel.events.slice(0, 3), [
    ['fader', -150],
    ['config', '/pipeline/0/bypassed', true],
    ['fader', -21.5],
  ], 'the ramp must reach silence before the live edit and restore the exact old volume only afterwards');
  assert.equal(state.bypass_nodes[0].bypassed, true);
  assert.equal(state.bypass_nodes[3].bypassed, false);
  assert.equal(channel.config.pipeline[3].bypassed, false);
  // Every crossover family is a range guard, not ordinary EQ. A refusal must
  // happen before SetConfigValue so the audible safety net is untouched.
  for (const [name, options] of [
    ['dsp_out1_f1_linkwitz_riley_lowpass', undefined],
    ['dsp_out1_f1_linkwitz_riley_lowpass', { crossover_acknowledged: false }],
    ['dsp_out1_f2_highpass', { crossover_acknowledged: 'true' }],
    ['dsp_out1_f3_butterworth_highpass', {}],
  ]) {
    const before = channel.pointers.length;
    const beforeFaders = channel.faderWrites.length;
    await assert.rejects(() => instance.setBypass(name, true, options), (error) => error.code === 'CROSSOVER_BYPASS_CONFIRMATION_REQUIRED');
    assert.equal(channel.pointers.length, before, `${name} must not reach CamillaDSP without explicit confirmation`);
    assert.equal(channel.faderWrites.length, beforeFaders, `${name} must be refused before any fade starts`);
  }
  assert.equal((await instance.snapshot()).bypass_nodes[1].bypassed, false);
  // Removing a crossover requires the separate acknowledgement. The ordinary
  // EQ, gain, polarity, compressor, and restoring processing remain allowed.
  state = await instance.setBypass('dsp_out1_f1_linkwitz_riley_lowpass', true, { crossover_acknowledged: true });
  assert.deepEqual(channel.pointers[1], ['/pipeline/1/bypassed', true]);
  assert.equal(state.bypass_nodes[1].bypassed, true);
  state = await instance.setBypass('dsp_out1_compressor', true);
  assert.deepEqual(channel.pointers[2], ['/pipeline/5/bypassed', true]);
  assert.equal(state.bypass_nodes[5].bypassed, true);
  await instance.setBypass('dsp_out1_f1_linkwitz_riley_lowpass', true);
  await instance.setBypass('dsp_out1_f1_linkwitz_riley_lowpass', false);
  assert.deepEqual(channel.pointers.at(-1), ['/pipeline/1/bypassed', false]);
  assert.equal((await instance.snapshot()).bypass_nodes[1].bypassed, false);
  await instance.setBypass('dsp_out1_f2_highpass', true, { crossover_acknowledged: true });
  assert.deepEqual(channel.pointers.at(-1), ['/pipeline/8/bypassed', true]);
  state = await instance.setBypass('dsp_out1_f4_lowshelf', true);
  assert.equal(state.bypass_nodes.at(-1).bypassed, true);
  for (const name of ['dsp_out1_limiter', 'dsp_out1_trim', 'unknown']) {
    const before = channel.pointers.length;
    await assert.rejects(() => instance.setBypass(name, true), (error) => error.code === 'BYPASS_NODE_NOT_FOUND');
    assert.equal(channel.pointers.length, before);
  }
  state = await instance.setBypass('dsp_out1_f1_peaking', false);
  assert.equal(state.bypass_nodes[0].bypassed, false);
  assert.deepEqual(channel.pointers.at(-1), ['/pipeline/0/bypassed', false]);
  await assert.rejects(() => instance.setBypass('dsp_out1_gain', 1), (error) => error.code === 'INVALID_REQUEST');
  await assert.rejects(() => instance.setBypass('', true), (error) => error.code === 'INVALID_REQUEST');
  assert.equal(channel.faders[0].volume, -21.5, 'validation failures leave the Main fader untouched');
  instance._test = { target: { kind: 'output', output: 1 } };
  await assert.rejects(() => instance.setBypass('dsp_out1_gain', true), (error) => error.code === 'TEST_ACTIVE');
});

test('workbench runtime: a failed live edit restores the old Main volume and reports the edit failure', async () => {
  const { instance, channel } = runtime();
  channel.faders[0].volume = -18;
  channel.config.pipeline = [{ type: 'Filter', channels: [0], names: ['dsp_out1_f1_peaking'], bypassed: false }];
  instance._config = JSON.parse(JSON.stringify(channel.config));
  channel.failNextConfig = true;
  await assert.rejects(() => instance.setBypass('dsp_out1_f1_peaking', true), /simulated config write failure/);
  assert.equal(channel.faders[0].volume, -18);
  assert.deepEqual(channel.events, [['fader', -150], ['fader', -18]]);
  assert.equal(channel.config.pipeline[0].bypassed, false);
});

test('workbench runtime: an unrecoverable fade-in is an explicit error, never a silent success', async () => {
  const { instance, channel } = runtime();
  channel.faders[0].volume = -18;
  channel.config.pipeline = [{ type: 'Filter', channels: [0], names: ['dsp_out1_f1_peaking'], bypassed: false }];
  instance._config = JSON.parse(JSON.stringify(channel.config));
  channel.failFaderRestore = true;
  await assert.rejects(() => instance.setBypass('dsp_out1_f1_peaking', true), (error) => error.code === 'FADE_RESTORE_FAILED');
  assert.equal(channel.faders[0].volume, -150, 'silence is factual and the error tells the caller to recover it');
  assert.equal(channel.config.pipeline[0].bypassed, true);
});
