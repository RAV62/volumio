'use strict';

// Exercises the native Volumio controller without touching a live audio setup.
// The backend subprocess is replaced with a deterministic in-memory bridge.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

process.env.DSPSTUDIO_ROOT = path.resolve(__dirname, '..', 'plugins', 'dspstudio', 'backend');
const Plugin = require('../plugins/dspstudio/index.js');

const FIXTURE = path.resolve(__dirname, '..', '.scratch', 'volumio-js-fixture');
const originalRunBridge = Plugin.prototype._runBridge;
const PluginError = Plugin._test.PluginError;
const sectionById = (ui, id) => ui.sections.find((section) => section.id === id);
async function showAdvanced(plugin) {
  const result = await plugin.advancedSave({ show_native_advanced: true });
  assert.equal(result.ok, true);
  assert.equal(result.show_native_advanced, true);
}

function digest(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
}

function fixture(name) {
  const root = path.join(FIXTURE, name);
  fs.mkdirSync(root, { recursive: true });
  const configFile = path.join(root, 'config.json');
  const toasts = [];
  const broadcasts = [];
  const endpoints = [];
  const router = {
    pluginManager: { getConfigurationFile: () => configFile },
    pushToastMessage: (type, title, message) => toasts.push({ type, title, message }),
    broadcastMessage: (channel, value) => broadcasts.push({ channel, value }),
    addPluginRestEndpoint: (value) => endpoints.push(value),
  };
  const plugin = new Plugin({ coreCommand: router, logger: console });
  return { root, configFile, toasts, broadcasts, endpoints, plugin };
}

function catalog() {
  return {
    schema: 'dspstudio.volumio.catalog.v1',
    profiles: [
      { id: 'unavailable-card', available: false, error: 'not connected' },
      { id: 'u7-prime-super', available: true, card_id: 'U7', channels: 8, device: 0, runtime: { busy: false, state: 'closed' } },
      {
        id: 'u7-prime-super-44100', available: true, card_id: 'U7', channels: 8, device: 0,
        description: 'Acceptance-only variant of u7-prime-super: the same USB identity, used to exercise input-rate conversion.',
        runtime: { busy: false, state: 'closed' },
      },
    ],
    templates: [
      { id: 'stereo_2_0', available: true, channels_needed: 2, matrix: 'transparent_stereo_8ch.json', dsp_profile: null },
      { id: 'four_way_4_0', available: true, channels_needed: 8, matrix: 'stage5_stereo_pairs_2to8.json', dsp_profile: 'stage5_four_way.starter.json' },
      { id: 'car_standard_8ch', available: true, channels_needed: 8, matrix: 'stage5c_car_standard_8ch_2to8.json', dsp_profile: 'stage5c_car_standard.starter.json' },
      { id: 'car_personal_6_0', available: true, channels_needed: 6, matrix: 'stage5d_car_6_0_reference_2to8.json', dsp_profile: 'stage5d_car_6_0_reference.json' },
    ],
    active: { exists: true, matrix: 'transparent_stereo_8ch', dsp_profile: null, rate: 48000, format: 'S16_LE', sha256: 'a'.repeat(64) },
    service: { active_state: 'active', sub_state: 'running', main_pid: 100, restarts: 1 },
  };
}

function preview(profile, template) {
  const candidate = `# generated ${profile} ${template}\n`;
  return {
    profile_id: profile, template_id: template,
    card: { card_id: 'U7', device: 0 },
    selected: { format: 'S16_LE', rate: 48000, capture_rate: 48000, resampling: false },
    preview_basis: 'current-active-config', inputs: { template: 'b'.repeat(64) },
    candidate_yaml: candidate, candidate_sha256: digest(candidate),
    fingerprint: digest(`${profile}|${template}|${candidate}`),
      dsp_profile_id: template === 'four_way_4_0' ? 'stage5_four_way_starter_v1'
        : (template === 'car_standard_8ch' ? 'stage5c_car_standard_8ch_starter_v1'
          : (template === 'car_personal_6_0' ? 'stage5d_car_6_0_reference_v1' : null)),
  };
}

function stubBridge(plugin, options = {}) {
  const calls = [];
  plugin._runBridge = async (args) => {
    calls.push(args);
    if (args[0] === 'catalog') return options.catalog || catalog();
    if (args[0] === 'preview') {
      const profile = args[args.indexOf('--profile') + 1];
      const template = args[args.indexOf('--template') + 1];
      if (!profile || !(options.catalog || catalog()).profiles.some((p) => p.id === profile && p.available)) {
        throw new PluginError('CARD_NOT_FOUND', 'card not connected');
      }
      return preview(profile, template);
    }
    if (args[0] === 'apply') {
      if (options.applyError) throw new PluginError(options.applyError, 'simulated apply failure');
      const evidence = { ok: true, verified_live: true, active_sha256_after: 'c'.repeat(64) };
      fs.writeFileSync(args[args.indexOf('--evidence') + 1], JSON.stringify(evidence));
      return evidence;
    }
    throw new Error('unexpected bridge call');
  };
  return calls;
}

function stubUpdater(plugin, options = {}) {
  const calls = [];
  const compareVersions = plugin._updater.compareVersions;
  plugin._updater = {
    compareVersions,
    startAutoCheck: () => calls.push('start'),
    stopAutoCheck: () => calls.push('stop'),
    checkForUpdate(callback) {
      calls.push('check');
      if (options.checkError) callback(new Error(options.checkError));
      else callback(null, {
        remoteVersion: options.remoteVersion || '9.8.7',
        version: options.remoteVersion || '9.8.7',
        updateAvailable: true,
      });
    },
    update(callback) {
      calls.push('update');
      if (options.updateError) callback(new Error(options.updateError));
      else callback(null, options.updateResult || {
        updated: true, version: options.remoteVersion || '9.8.7', restartScheduled: true,
      });
    },
  };
  return calls;
}

test.afterEach(() => {
  fs.rmSync(FIXTURE, { recursive: true, force: true });
});

test.after(() => {
  Plugin.prototype._runBridge = originalRunBridge;
});

test('production separates packaged assets from the writable live state', () => {
  const entry = path.resolve(__dirname, '..', 'plugins', 'dspstudio', 'index.js');
  const inspect = 'const P=require(process.argv[1]);'
    + 'const p=new P({coreCommand:{},logger:{}});'
    + 'process.stdout.write(JSON.stringify({root:p._personal.root,stateRoot:p._personal.stateRoot}));';
  const clean = Object.assign({}, process.env);
  delete clean.DSPSTUDIO_ROOT;
  delete clean.DSPSTUDIO_STATE_ROOT;
  const production = spawnSync(process.execPath, ['-e', inspect, entry], { env: clean, encoding: 'utf8' });
  assert.equal(production.status, 0, production.stderr);
  assert.deepEqual(JSON.parse(production.stdout), {
    root: '/opt/dspstudio-volumio', stateRoot: '/home/volumio/dsp-studio',
  });
  const separate = spawnSync(process.execPath, ['-e', inspect, entry], {
    env: Object.assign({}, clean, {
      DSPSTUDIO_ROOT: '/test/trusted-assets', DSPSTUDIO_STATE_ROOT: '/test/live-state',
    }),
    encoding: 'utf8',
  });
  assert.equal(separate.status, 0, separate.stderr);
  assert.deepEqual(JSON.parse(separate.stdout), {
    root: '/test/trusted-assets', stateRoot: '/test/live-state',
  });
});

test('asset reads, previews and built-in apply carry the separate state root', async () => {
  const { plugin } = fixture('split-roots');
  const calls = stubBridge(plugin);
  const stateRoot = path.resolve(__dirname, '..', 'plugins', 'dspstudio', 'backend');
  const prepared = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'stereo_2_0' });
  assert.equal(prepared.ok, true);
  const applied = await plugin.applyConfirmed({ confirm_apply: true });
  assert.equal(applied.ok, true);
  for (const command of ['catalog', 'preview', 'apply']) {
    const args = calls.find((call) => call[0] === command);
    assert.ok(args, `missing ${command}`);
    assert.equal(args[args.indexOf('--root') + 1], stateRoot);
    assert.equal(args[args.indexOf('--state-root') + 1], stateRoot);
  }
});

function draftFor(base) {
  const outputs = Array.from({ length: 8 }, (_, index) => ({
    output: index + 1, enabled: false, name: '', source: null, range: { kind: 'full' },
    gain_db: 0, delay_ms: 0, inverted: false,
  }));
  outputs[0] = { output: 1, enabled: true, name: 'LF', source: 'L', range: { kind: 'full' }, gain_db: 0, delay_ms: 0, inverted: false };
  outputs[1] = { output: 2, enabled: true, name: 'RF', source: 'R', range: { kind: 'full' }, gain_db: 0, delay_ms: 0, inverted: false };
  if (base !== 'car_personal_6_0') return { scheme: { name: 'New scheme', note: '', base: { kind: 'builtin', id: base }, outputs }, omitted_filters: [] };
  outputs[0] = { output: 1, enabled: true, name: 'LFtw', source: 'L', range: { kind: 'highpass', low_hz: 2000 }, gain_db: -10, delay_ms: 3.4375, inverted: false };
  outputs[1] = { output: 2, enabled: true, name: 'RFtw', source: 'R', range: { kind: 'highpass', low_hz: 2000 }, gain_db: -10, delay_ms: 3.3333333333333335, inverted: false };
  outputs[2] = { output: 3, enabled: true, name: 'LFmid', source: 'L', range: { kind: 'bandpass', low_hz: 120, high_hz: 2000 }, gain_db: -3, delay_ms: 2.1875, inverted: false };
  outputs[3] = { output: 4, enabled: true, name: 'RFmid', source: 'R', range: { kind: 'bandpass', low_hz: 120, high_hz: 2000 }, gain_db: -3, delay_ms: 2.0833333333333335, inverted: false };
  outputs[4] = { output: 5, enabled: true, name: 'Lsub', source: 'sum', range: { kind: 'lowpass', high_hz: 120 }, gain_db: -1, delay_ms: 0, inverted: false };
  outputs[5] = { output: 6, enabled: true, name: 'Rsub', source: 'sum', range: { kind: 'lowpass', high_hz: 120 }, gain_db: -1, delay_ms: 0, inverted: false };
  outputs[6].name = 'Lrear';
  outputs[7].name = 'Rrear';
  return {
    scheme: { name: 'New scheme', note: '', base: { kind: 'builtin', id: base }, outputs },
    omitted_filters: [
      { output: 3, type: 'peaking', freq_hz: 300, gain_db: 6 },
      { output: 3, type: 'peaking', freq_hz: 1380.7, gain_db: -3 },
      { output: 4, type: 'peaking', freq_hz: 800, gain_db: 6 },
      { output: 4, type: 'peaking', freq_hz: 1380.7, gain_db: -3 },
    ],
  };
}

// In-memory stand-in for the JSON/stdin scheme commands.  Only catalog and
// scheme-* are accepted here: any accidental legacy apply call fails loudly.
function personalBackend(plugin, options = {}) {
  const calls = [];
  const revisions = new Map();
  const now = '2026-12-29T20:00:00Z';
  const backend = {
    calls, revisions, conflictNext: false, failPreview: false, applyError: null, history: [],
    latest(id) { const list = revisions.get(id); return list && list[list.length - 1]; },
  };
  plugin._runBridge = async (args, opts = {}) => {
    calls.push({ args, input: opts.input, elevated: opts.elevated === true });
    const at = (flag) => args[args.indexOf(flag) + 1];
    if (args[0] === 'catalog') return options.catalog || catalog();
    if (args[0] === 'apply' || args[0] === 'preview') throw new Error(`unexpected legacy operation: ${args[0]}`);
    if (args[0] === 'schemes') {
      return { ok: true, schemes: [...revisions.values()].map((list) => {
        const latest = list[list.length - 1];
        return {
          id: latest.id, name: latest.revision.scheme.name, note: latest.revision.scheme.note,
          current_revision: latest.current_revision, created_at: now, updated_at: now,
          enabled_outputs: latest.revision.scheme.outputs.filter((item) => item.enabled).map((item) => item.output),
        };
      }) };
    }
    if (args[0] === 'scheme-draft') {
      const base = at('--template');
      return { ok: true, schema: 'dspstudio.volumio.scheme_draft.v1', base_id: base,
        scheme: draftFor(base).scheme, omitted_filters: (options.draft || draftFor(base)).omitted_filters };
    }
    if (args[0] === 'scheme-create') {
      const list = [];
      const view = { ok: true, id: 'sch_0000000000000001', current_revision: 1, created_at: now, updated_at: now, is_current: true,
        revision: { revision: 1, created_at: now, scheme: JSON.parse(JSON.stringify(opts.input)) } };
      list.push(view); revisions.set(view.id, list);
      return JSON.parse(JSON.stringify(view));
    }
    if (args[0] === 'scheme-get') {
      const list = revisions.get(at('--scheme-id'));
      if (!list) throw new PluginError('SCHEME_NOT_FOUND', 'not found');
      return JSON.parse(JSON.stringify(list[list.length - 1]));
    }
    if (args[0] === 'scheme-update') {
      if (backend.conflictNext) {
        backend.conflictNext = false;
        throw new PluginError('SCHEME_REVISION_CONFLICT', 'backend bilingual conflict text');
      }
      const id = at('--scheme-id');
      const list = revisions.get(id);
      const latest = list[list.length - 1];
      if (Number(at('--expected-revision')) !== latest.current_revision) throw new PluginError('SCHEME_REVISION_CONFLICT', 'stale');
      const version = latest.current_revision + 1;
      const view = { ok: true, id, current_revision: version, created_at: now, updated_at: now, is_current: true,
        revision: { revision: version, created_at: now, scheme: JSON.parse(JSON.stringify(opts.input)) } };
      list.push(view);
      return JSON.parse(JSON.stringify(view));
    }
    if (args[0] === 'scheme-preview') {
      if (backend.failPreview) throw new PluginError('CARD_NOT_FOUND', 'no card for preview');
      const list = revisions.get(at('--scheme-id'));
      const version = Number(at('--revision'));
      if (!list || !list.some((item) => item.current_revision === version)) throw new PluginError('SCHEME_REVISION_NOT_FOUND', 'missing revision');
      const current = list[list.length - 1];
      return { ok: true, schema: 'dspstudio.volumio.scheme_preview.v1', profile_id: at('--profile'),
        scheme_id: at('--scheme-id'), revision: version, current_revision: current.current_revision, is_current: version === current.current_revision,
        card: { card_id: 'U7', device: 0 }, selected: { format: 'S16_LE', rate: 48000, capture_rate: 48000, resampling: false },
        preview_basis: 'current-active-config', preview_fingerprint: 'c'.repeat(64), fingerprint: 'c'.repeat(64), candidate_sha256: 'd'.repeat(64),
        candidate_yaml: `# personal preview ${version}\n`, dsp_profile_id: `user_sch_0000000000000001_r${version}` };
    }
    if (args[0] === 'scheme-history') return { ok: true, attempts: backend.history.slice() };
    if (args[0] === 'scheme-apply') {
      if (opts.elevated !== true) throw new PluginError('NEEDS_ROOT', 'a root helper is required');
      const list = revisions.get(at('--scheme-id'));
      const version = Number(at('--revision'));
      if (!list || !list.some((item) => item.current_revision === version)) throw new PluginError('SCHEME_REVISION_NOT_FOUND', 'missing revision');
      const failure = backend.applyError || (at('--expected-fingerprint') !== 'c'.repeat(64) ? 'PLAN_STALE' : null);
      const record = {
        id: 'attempt-1', scheme_id: at('--scheme-id'), scheme_name: backend.latest(at('--scheme-id')).revision.scheme.name,
        revision: version, profile_id: at('--profile'), ok: !failure, verified_live: !failure,
        ...(failure ? { error: { code: failure, message: 'simulated personal apply failure' } } : {}),
        active_sha256_after: 'd'.repeat(64), previous_scheme: null, timestamp_utc: now,
      };
      backend.history.unshift(record);
      if (failure) throw new PluginError(failure, 'simulated personal apply failure');
      return { ok: true, verified_live: true, history: record };
    }
    throw new Error(`unexpected bridge call: ${args[0]}`);
  };
  return backend;
}

test('personal scheme UI starts empty, offers four starters, and has no implicit editor', async () => {
  const { plugin, toasts } = fixture('personal-empty');
  const backend = personalBackend(plugin);
  await showAdvanced(plugin);
  const ui = await plugin.getUIConfig();
  assert.equal(sectionById(ui, 'my_meta'), undefined);
  assert.equal(sectionById(ui, 'my_preview'), undefined);
  assert.equal(ui.sections.some((section) => /^my_out_/.test(section.id)), false);
  const open = sectionById(ui, 'my_open');
  assert.deepEqual(open.saveButton.data, ['my_open_id']);
  assert.equal(open.onSave.method, 'openMyScheme');
  assert.equal(open.content.find((item) => item.id === 'my_open_id').options[0].value, '');
  const fresh = sectionById(ui, 'my_new');
  assert.equal(fresh.onSave.method, 'createMyScheme');
  assert.deepEqual(fresh.saveButton.data, ['my_base_id']);
  const base = fresh.content.find((item) => item.id === 'my_base_id');
  assert.equal(base.value.value, 'stereo_2_0');
  assert.deepEqual(base.options.map((item) => item.value), ['car_personal_6_0', 'stereo_2_0', 'four_way_4_0', 'car_standard_8ch']);
  assert.match(fresh.content.find((item) => item.id === 'my_new_about').description, /four EQ bands.*NOT be copied/);
  const selection = await plugin.openMyScheme({ my_open_id: '' });
  assert.equal(selection.ok, false);
  assert.match(toasts.at(-1).message, /Choose an option/);
    assert.equal(backend.calls.some((call) => ['scheme-create', 'scheme-update', 'scheme-preview', 'apply', 'scheme-apply'].includes(call.args[0])), false);
});

test('creating a personal scheme sends the draft on stdin, discloses omitted EQ, and only previews', async () => {
  const { plugin, toasts, root } = fixture('personal-create');
  const backend = personalBackend(plugin, { draft: draftFor('car_personal_6_0') });
  await plugin.languageSave({ ui_lang: 'ru' });
  backend.calls.length = 0;
  const result = await plugin.createMyScheme({ my_base_id: 'car_personal_6_0' });
  assert.equal(result.ok, true);
  assert.equal(result.saved, true);
  assert.equal(result.revision, 1);
  assert.equal(result.preview, true);
  const draftCall = backend.calls.find((call) => call.args[0] === 'scheme-draft');
  assert.equal(draftCall.args[draftCall.args.indexOf('--template') + 1], 'car_personal_6_0');
  const createCall = backend.calls.find((call) => call.args[0] === 'scheme-create');
  assert.equal(createCall.input.name, 'Моя схема');
  assert.match(createCall.input.note, /НЕ перенесена/);
  assert.equal(createCall.input.outputs.length, 8);
  const previewCall = backend.calls.find((call) => call.args[0] === 'scheme-preview');
  assert.equal(previewCall.args[previewCall.args.indexOf('--profile') + 1], 'u7-prime-super');
  assert.equal(previewCall.args[previewCall.args.indexOf('--revision') + 1], '1');
  assert.equal(backend.calls.some((call) => ['apply', 'preview'].includes(call.args[0])), false);

  await showAdvanced(plugin);
  const ui = await plugin.getUIConfig();
  const meta = sectionById(ui, 'my_meta');
  assert.equal(meta.content.find((item) => item.id === 'my_meta_name').value, 'Моя схема');
  assert.match(meta.content.find((item) => item.id === 'my_omitted').description, /300 Гц.*6,0 дБ.*1380,7 Гц.*−3,0 дБ.*800 Гц/);
  for (let i = 1; i <= 8; i += 1) {
    const card = sectionById(ui, `my_out_${i}`);
    assert.ok(card);
    assert.equal(card.onSave.method, `saveMyOutput${i}`);
    assert.deepEqual(card.saveButton.data, ['enabled', 'name', 'source', 'range_kind', 'low_hz', 'high_hz', 'gain_db', 'delay_ms', 'inverted'].map((key) => `my_out_${i}_${key}`));
    assert.equal(card.content.length, 9);
    assert.equal(card.content.find((item) => item.id === `my_out_${i}_gain_db`).element, 'input');
  }
  assert.equal(sectionById(ui, 'my_out_1').content.find((item) => item.id === 'my_out_1_low_hz').value, '2000');
  assert.equal(sectionById(ui, 'my_out_7').content.find((item) => item.id === 'my_out_7_enabled').value, false);
  const calculation = sectionById(ui, 'my_preview');
  assert.equal(calculation.onSave, undefined);
  assert.equal(calculation.saveButton, undefined);
  assert.match(calculation.content.find((item) => item.id === 'my_preview_status').description, /ревизия 1.*звук НЕ переключён/i);
  assert.match(calculation.content.find((item) => item.id === 'my_preview_out_1').description, /Левый канал.*выше 2000 Гц.*уровень −10 дБ.*3,438 мс/);
  assert.match(calculation.content.find((item) => item.id === 'my_preview_out_5').description, /Сумма L \+ R.*ниже 120 Гц.*полярность прямая/);
  assert.match(calculation.content.find((item) => item.id === 'my_preview_out_7').description, /выключен и будет молчать/);
  assert.match(toasts.at(-1).message, /сохранена как новая ревизия.*звук не изменён/);
  assert.equal(fs.existsSync(path.join(root, 'plans')), true);
  assert.equal(fs.readdirSync(path.join(root, 'plans')).length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).template_id, 'stereo_2_0');
});

test('saving one output creates an immutable revision and never includes other unsaved cards', async () => {
  const { plugin, toasts } = fixture('personal-revision');
  const backend = personalBackend(plugin, { draft: draftFor('car_personal_6_0') });
  await showAdvanced(plugin);
  await plugin.languageSave({ ui_lang: 'ru' });
  assert.equal((await plugin.createMyScheme({ my_base_id: 'car_personal_6_0' })).ok, true);
  const oldRecord = JSON.stringify(backend.latest('sch_0000000000000001'));
  const oldOutput2 = JSON.stringify(backend.latest('sch_0000000000000001').revision.scheme.outputs[1]);
  backend.calls.length = 0;
  const result = await plugin.saveMyOutput1({
    my_out_1_enabled: 'true', my_out_1_name: 'L tweet', my_out_1_source: { value: 'L', label: 'Left' },
    my_out_1_range_kind: 'bandpass', my_out_1_low_hz: '200,5', my_out_1_high_hz: '3000',
    my_out_1_gain_db: '-7,5', my_out_1_delay_ms: '0,25', my_out_1_inverted: true,
  });
  assert.equal(result.ok, true);
  assert.equal(result.revision, 2);
  assert.equal(result.preview, true);
  const update = backend.calls.find((call) => call.args[0] === 'scheme-update');
  assert.equal(update.args[update.args.indexOf('--expected-revision') + 1], '1');
  assert.deepEqual(update.input.outputs[0], {
    output: 1, enabled: true, name: 'L tweet', source: 'L',
    range: {
      kind: 'bandpass', low_hz: 200.5, high_hz: 3000,
      low_type: 'linkwitz_riley', low_order: 4, high_type: 'linkwitz_riley', high_order: 4,
    },
    gain_db: -7.5, delay_ms: 0.25, inverted: true, eq: [], compressor: null,
  });
  assert.equal(JSON.stringify(update.input.outputs[1]), oldOutput2);
  assert.equal(backend.revisions.get('sch_0000000000000001').length, 2);
  assert.notEqual(JSON.stringify(backend.latest('sch_0000000000000001')), oldRecord);
  // Simulate an external change of an intermediate revision: only the newest
  // local copy is current; the first revision object must still be untouched.
  assert.equal(JSON.stringify(backend.revisions.get('sch_0000000000000001')[0]), oldRecord);
  assert.equal(JSON.stringify(backend.revisions.get('sch_0000000000000001')[0].revision.scheme.outputs[0].gain_db), '-10');
  const previewCall = backend.calls.find((call) => call.args[0] === 'scheme-preview');
  assert.equal(previewCall.args[previewCall.args.indexOf('--revision') + 1], '2');
  assert.equal(backend.calls.some((call) => ['apply', 'preview'].includes(call.args[0])), false);
  const ui = await plugin.getUIConfig();
  assert.equal(sectionById(ui, 'my_out_1').content.find((item) => item.id === 'my_out_1_gain_db').value, '-7.5');
  assert.equal(sectionById(ui, 'my_meta').content.find((item) => item.id === 'my_editor_state').description, 'Моя схема · сохранённая ревизия 2');
  assert.match(sectionById(ui, 'my_preview').content.find((item) => item.id === 'my_preview_out_1').description, /от 200,5 до 3000 Гц.*уровень −7,5 дБ.*0,25 мс.*обратная/);
  assert.match(toasts.at(-1).message, /сохранена как новая ревизия.*звук не изменён/);
});

test('a stale personal save is refused, keeps the draft intact, and succeeds after reopening', async () => {
  const { plugin, toasts } = fixture('personal-conflict');
  const backend = personalBackend(plugin);
  await showAdvanced(plugin);
  assert.equal((await plugin.createMyScheme({ my_base_id: 'stereo_2_0' })).ok, true);
  backend.conflictNext = true;
  const refused = await plugin.saveMyMeta({ my_meta_name: 'Must not stick', my_meta_note: 'stale edit' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'SCHEME_REVISION_CONFLICT');
  assert.match(refused.error.message, /changed on the Pi.*Nothing was overwritten/);
  assert.equal(toasts.at(-1).type, 'error');
  assert.equal(plugin._personal.scheme.name, 'My scheme');
  assert.equal(plugin._personal.revision, 1);
  assert.equal(backend.revisions.get('sch_0000000000000001').length, 1);
  assert.equal(backend.calls.some((call) => call.args[0] === 'apply'), false);
  const reopened = await plugin.openMyScheme({ my_open_id: 'sch_0000000000000001' });
  assert.equal(reopened.ok, true);
  assert.equal(reopened.revision, 1);
  const saved = await plugin.saveMyMeta({ my_meta_name: 'Room tune', my_meta_note: 'Measurements from Tuesday' });
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 2);
  assert.equal(plugin._personal.scheme.name, 'Room tune');
  assert.equal(backend.latest('sch_0000000000000001').revision.scheme.name, 'Room tune');
  assert.equal(backend.latest('sch_0000000000000001').revision.scheme.outputs.length, 8);
  const ui = await plugin.getUIConfig();
  assert.equal(sectionById(ui, 'my_open').content.find((item) => item.id === 'my_open_id').value.value, 'sch_0000000000000001');
  assert.match(sectionById(ui, 'my_open').content.find((item) => item.id === 'my_open_id').options[0].label, /Room tune.*outputs 1, 2.*revision 2/);
});

test('a failed calculation still preserves the saved revision and does not claim a preview', async () => {
  const { plugin, toasts } = fixture('personal-preview-failure');
  const backend = personalBackend(plugin, { draft: draftFor('stereo_2_0') });
  await showAdvanced(plugin);
  backend.failPreview = true;
  const result = await plugin.createMyScheme({ my_base_id: 'stereo_2_0' });
  assert.equal(result.ok, true);
  assert.equal(result.saved, true);
  assert.equal(result.preview, false);
  assert.equal(result.revision, 1);
  assert.equal(backend.revisions.get('sch_0000000000000001').length, 1);
  assert.match(toasts.at(-1).message, /saved as a new revision, but its preview could not be calculated.*sound was not changed/);
  assert.equal(backend.calls.some((call) => call.args[0] === 'apply'), false);
  const ui = await plugin.getUIConfig();
  const preview = sectionById(ui, 'my_preview');
  assert.ok(preview.content.find((item) => item.id === 'my_preview_error'));
  assert.equal(preview.content.some((item) => item.id.startsWith('my_preview_out_')), false);
  assert.equal(preview.saveButton, undefined);
  backend.failPreview = false;
  const invalid = await plugin.saveMyOutput2({ my_out_2_name: 'Changed but bad corner', my_out_2_range_kind: 'lowpass', my_out_2_high_hz: 'abc' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'MY_SCHEME_INVALID_NUMBER');
  assert.match(invalid.error.message, /Enter a valid number/);
  assert.equal(backend.revisions.get('sch_0000000000000001').length, 1, 'invalid local input must not reach the backend');
});

test('personal apply requires a fresh explicit switch, uses the elevated helper and shows success and history', async () => {
  const { plugin, toasts } = fixture('personal-apply-confirm');
  const backend = personalBackend(plugin, { draft: draftFor('stereo_2_0') });
  await showAdvanced(plugin);
  const created = await plugin.createMyScheme({ my_base_id: 'stereo_2_0' });
  assert.equal(created.ok, true);
  const schemeId = 'sch_0000000000000001';
  assert.equal(backend.history.length, 0);
  assert.equal(backend.calls.some((call) => call.args[0] === 'scheme-apply'), false, 'preview alone must never switch audio');

  const refused = await plugin.applyMyScheme({});
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal(backend.calls.some((call) => call.args[0] === 'scheme-apply'), false, 'an unconfirmed switch must not reach even the helper');
  assert.equal(backend.history.length, 0);
  assert.match(toasts.at(-1).message, /Personal scheme not applied: Confirmation was not given\. Nothing was changed\./);

  const applied = await plugin.applyMyScheme({ my_confirm_apply: true });
  assert.equal(applied.ok, true);
  assert.equal(applied.verified_live, true);
  assert.equal(applied.scheme_id, schemeId);
  assert.equal(applied.revision, 1);
  const call = backend.calls.filter((item) => item.args[0] === 'scheme-apply').at(-1);
  assert.equal(call.elevated, true);
  for (const pair of [['--profile', 'u7-prime-super'], ['--scheme-id', schemeId], ['--revision', '1'], ['--expected-fingerprint', 'c'.repeat(64)]]) {
    assert.equal(call.args[call.args.indexOf(pair[0]) + 1], pair[1]);
  }
  assert.equal(call.args.includes('--yaml'), false, 'the helper must use the immutable saved revision, not text from the UI');
  assert.equal(backend.calls.some((item) => item.args[0] === 'apply'), false);
  assert.equal(backend.history.length, 1);
  assert.equal(backend.history[0].ok, true);
  assert.equal(backend.history[0].verified_live, true);
  assert.match(toasts.at(-1).message, /Personal scheme applied and verified live/);

  let ui = await plugin.getUIConfig();
  let applySection = sectionById(ui, 'my_apply');
  assert.match(applySection.content.find((item) => item.id === 'my_apply_last').description, /Last attempt: applied and verified live/);
  assert.equal(applySection.content.find((item) => item.id === 'my_confirm_apply').value, false, 'confirmation is never remembered');
  let history = sectionById(ui, 'my_history');
  assert.match(history.content.find((item) => item.id === 'my_history_1').description, /applied and verified live.*Previous: the active configuration before the switch/);

  backend.applyError = 'PLAN_STALE';
  const failed = await plugin.applyMyScheme({ my_confirm_apply: true });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, 'PLAN_STALE');
  assert.equal(backend.history.length, 2, 'the attempted switch is recorded even when it is refused');
  assert.equal(backend.history[0].ok, false);
  assert.equal(backend.history[0].error.code, 'PLAN_STALE');
  assert.match(toasts.at(-1).message, /Personal scheme not applied: The prepared plan is out of date\. Prepare the scheme again\./);
  ui = await plugin.getUIConfig();
  applySection = sectionById(ui, 'my_apply');
  assert.match(applySection.content.find((item) => item.id === 'my_apply_last').description, /Last attempt: not applied \(PLAN_STALE\)/);
  assert.equal(applySection.content.find((item) => item.id === 'my_confirm_apply').value, false);
  history = sectionById(ui, 'my_history');
  assert.match(history.content.find((item) => item.id === 'my_history_1').description, /not applied \(PLAN_STALE\)/);
  assert.match(history.content.find((item) => item.id === 'my_history_2').description, /applied and verified live/);
  assert.equal(backend.calls.filter((item) => item.args[0] === 'scheme-apply').every((item) => item.elevated === true), true);
});

test('the real bridge stores UI-built 2.0, 2.1, 4.0 and 4.1 through stdin and survives a page reload', async () => {
  const { plugin, root } = fixture('personal-real-bridge');
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dspstudio-js-schemes-'));
  const previousRoot = process.env.DSPSTUDIO_DATA_ROOT;
  process.env.DSPSTUDIO_DATA_ROOT = dataRoot;
  const realCalls = [];
  const previewCalls = [];
  const tracked = [
    'plugins/dspstudio/templates/stereo_2_0.json',
    'plugins/dspstudio/templates/four_way_4_0.json',
    'plugins/dspstudio/backend/configs/stage5d_car_6_0_reference.json',
    'plugins/dspstudio/backend/configs/stage5d_car_6_0_reference_2to8.json',
  ];
  const rootProject = path.resolve(__dirname, '..');
  const bridgeRoot = path.join(rootProject, 'plugins', 'dspstudio', 'backend');
  const hashes = () => tracked.map((item) => digest(fs.readFileSync(path.join(rootProject, item))));
  const before = hashes();
  // Only a physical card probe is simulated. Drafting, stdin JSON, validation,
  // revision storage and listing all run in the actual production subprocess.
  plugin._runBridge = async (args, opts = {}) => {
    if (['apply', 'preview'].includes(args[0])) throw new Error(`forbidden live command: ${args[0]}`);
    if (args[0] === 'catalog') return catalog();
    if (args[0] === 'scheme-preview') {
      previewCalls.push(args);
      const id = args[args.indexOf('--scheme-id') + 1];
      const revision = Number(args[args.indexOf('--revision') + 1]);
      return {
        ok: true, schema: 'dspstudio.volumio.scheme_preview.v1', scheme_id: id, revision,
        card: { card_id: 'U7', device: 0 }, selected: { format: 'S16_LE', rate: 48000 },
        candidate_yaml: `# rendered revision ${revision}\n`, candidate_sha256: 'e'.repeat(64),
      };
    }
    realCalls.push(args[0]);
    return originalRunBridge.call(plugin, args, opts);
  };
  try {
    const created = await plugin.createMyScheme({ my_base_id: 'stereo_2_0' });
    assert.equal(created.ok, true, JSON.stringify(created));
    assert.equal(created.saved, true);
    assert.equal(created.preview, true);
    assert.equal(created.revision, 1);
    assert.match(created.scheme_id, /^sch_[a-z0-9]{16}$/);
    const edited = await plugin.saveMyOutput3({
      my_out_3_enabled: true, my_out_3_name: 'Subwoofer', my_out_3_source: 'sum',
      my_out_3_range_kind: 'lowpass', my_out_3_high_hz: '100',
      my_out_3_gain_db: '-1', my_out_3_delay_ms: '0', my_out_3_inverted: false,
    });
    assert.equal(edited.ok, true, JSON.stringify(edited));
    assert.equal(edited.revision, 2);
    assert.ok(realCalls.includes('scheme-draft'));
    assert.ok(realCalls.includes('scheme-create'));
    assert.ok(realCalls.includes('scheme-update'));
    assert.equal(realCalls.some((name) => ['apply', 'preview'].includes(name)), false);
    assert.equal(previewCalls.length, 2);
    const read = await originalRunBridge.call(plugin, [
      'scheme-get', '--root', bridgeRoot, '--data-root', dataRoot, '--scheme-id', created.scheme_id,
    ]);
    assert.equal(read.current_revision, 2);
    const outputs = read.revision.scheme.outputs;
    assert.deepEqual(outputs.slice(0, 2).map((item) => [item.enabled, item.source, item.range.kind]), [
      [true, 'L', 'full'], [true, 'R', 'full'],
    ]);
    assert.deepEqual(outputs[2], {
      output: 3, enabled: true, name: 'Subwoofer', source: 'sum',
      range: { kind: 'lowpass', high_hz: 100, high_type: 'linkwitz_riley', high_order: 4 },
      gain_db: -1, delay_ms: 0, inverted: false, eq: [], compressor: null,
    });
    assert.equal(outputs.slice(3).every((item) => item.enabled === false && item.source === null), true);
    assert.equal(fs.existsSync(path.join(dataRoot, 'user_store.json')), true);
    assert.deepEqual(hashes(), before);
    // A fresh controller represents reopening Volumio or another browser.
    const reloaded = fixture('personal-real-bridge-reloaded');
    reloaded.plugin._runBridge = plugin._runBridge;
    await showAdvanced(reloaded.plugin);
    const ui = await reloaded.plugin.getUIConfig();
    const options = sectionById(ui, 'my_open').content.find((item) => item.id === 'my_open_id').options;
    assert.ok(options.some((item) => item.value === created.scheme_id && /2/.test(item.label)));
    const opened = await reloaded.plugin.openMyScheme({ my_open_id: created.scheme_id });
    assert.equal(opened.ok, true);
    assert.equal(opened.revision, 2);
    const reopened = await reloaded.plugin.getUIConfig();
    assert.equal(sectionById(reopened, 'my_out_3').content.find((item) => item.id === 'my_out_3_high_hz').value, '100');
    assert.equal(sectionById(reopened, 'my_out_3').content.find((item) => item.id === 'my_out_3_source').value.value, 'sum');
    assert.equal(sectionById(reopened, 'my_out_3').content.find((item) => item.id === 'my_out_3_enabled').value, true);

    // A native settings-form save follows a Workbench tuning edit. Its payload
    // only knows gain/delay/polarity and the old cutoff kind: it must not reset
    // crossover family/order, PEQ or the compressor that it cannot display.
    const shaped = JSON.parse(JSON.stringify(read.revision.scheme));
    shaped.outputs[2].range.high_type = 'butterworth';
    shaped.outputs[2].range.high_order = 3;
    shaped.outputs[2].eq = [
      { enabled: true, type: 'lowshelf', freq_hz: 80, gain_db: 3.5, q: 0.8 },
      { enabled: false, type: 'peaking', freq_hz: 1000, gain_db: 12, q: 1 },
    ];
    shaped.outputs[2].compressor = {
      enabled: true, threshold_db: -12, ratio: 3, attack_ms: 5, release_ms: 120, makeup_gain_db: 2,
    };
    const shapedSaved = await originalRunBridge.call(plugin, [
      'scheme-update', '--root', bridgeRoot, '--data-root', dataRoot,
      '--scheme-id', created.scheme_id, '--expected-revision', '2',
    ], { input: shaped });
    assert.equal(shapedSaved.current_revision, 3);
    const openedShaped = await plugin.openMyScheme({ my_open_id: created.scheme_id });
    assert.equal(openedShaped.ok, true);
    assert.equal(openedShaped.revision, 3);
    const compatSaved = await plugin.saveMyOutput3({ my_out_3_gain_db: '-1.5' });
    assert.equal(compatSaved.ok, true, JSON.stringify(compatSaved));
    assert.equal(compatSaved.revision, 4);
    const afterCompat = (await originalRunBridge.call(plugin, [
      'scheme-get', '--root', bridgeRoot, '--data-root', dataRoot, '--scheme-id', created.scheme_id,
    ])).revision.scheme.outputs[2];
    assert.equal(afterCompat.gain_db, -1.5);
    assert.deepEqual(afterCompat.range, {
      kind: 'lowpass', high_hz: 100, high_type: 'butterworth', high_order: 3,
    });
    assert.deepEqual(afterCompat.eq, shaped.outputs[2].eq);
    assert.deepEqual(afterCompat.compressor, shaped.outputs[2].compressor);

    const storeRead = (id) => originalRunBridge.call(plugin, [
      'scheme-get', '--root', bridgeRoot, '--data-root', dataRoot, '--scheme-id', id,
    ]);
    // 2.0: the safe built-in baseline becomes the first saved personal revision.
    const stereo = await plugin.createMyScheme({ my_base_id: 'stereo_2_0' });
    assert.equal(stereo.ok, true, JSON.stringify(stereo));
    assert.deepEqual((await storeRead(stereo.scheme_id)).revision.scheme.outputs.filter((item) => item.enabled), [
      { output: 1, enabled: true, name: 'L', source: 'L', range: { kind: 'full' }, gain_db: 0, delay_ms: 0, inverted: false, eq: [], compressor: null },
      { output: 2, enabled: true, name: 'R', source: 'R', range: { kind: 'full' }, gain_db: 0, delay_ms: 0, inverted: false, eq: [], compressor: null },
    ]);

    // 4.0: start from the built-in four-way stereo crossover and switch off the
    // lower two channel pairs, leaving exactly four driver assignments.
    const four = await plugin.createMyScheme({ my_base_id: 'four_way_4_0' });
    assert.equal(four.ok, true, JSON.stringify(four));
    for (const index of [5, 6, 7, 8]) {
      const off = await plugin[`saveMyOutput${index}`]({ [`my_out_${index}_enabled`]: false });
      assert.equal(off.ok, true, JSON.stringify(off));
    }
    const fourStored = await storeRead(four.scheme_id);
    assert.equal(fourStored.current_revision, 5);
    assert.deepEqual(fourStored.revision.scheme.outputs.filter((item) => item.enabled).map((item) => [item.output, item.source]),
      [[1, 'L'], [2, 'R'], [3, 'L'], [4, 'R']]);
    assert.equal(fourStored.revision.scheme.outputs.slice(4).every((item) => item.source === null), true);

    // 4.1: keep four filtered front channels, mute the bass pair's right leg
    // and turn the remaining channel 7 into one normalized L+R subwoofer.
    const fourSub = await plugin.createMyScheme({ my_base_id: 'four_way_4_0' });
    assert.equal(fourSub.ok, true, JSON.stringify(fourSub));
    for (const index of [5, 6, 8]) {
      const off = await plugin[`saveMyOutput${index}`]({ [`my_out_${index}_enabled`]: false });
      assert.equal(off.ok, true, JSON.stringify(off));
    }
    const sub = await plugin.saveMyOutput7({
      my_out_7_enabled: true, my_out_7_name: 'Subwoofer', my_out_7_source: 'sum',
      my_out_7_range_kind: 'lowpass', my_out_7_high_hz: '100', my_out_7_gain_db: '-1',
      my_out_7_delay_ms: '2,5', my_out_7_inverted: true,
    });
    assert.equal(sub.ok, true, JSON.stringify(sub));
    const fourSubStored = await storeRead(fourSub.scheme_id);
    assert.deepEqual(fourSubStored.revision.scheme.outputs.filter((item) => item.enabled).map((item) => item.output), [1, 2, 3, 4, 7]);
    assert.deepEqual(fourSubStored.revision.scheme.outputs[6], {
      output: 7, enabled: true, name: 'Subwoofer', source: 'sum',
      range: { kind: 'lowpass', high_hz: 100, high_type: 'linkwitz_riley', high_order: 4 },
      gain_db: -1, delay_ms: 2.5, inverted: true,
      eq: [
        { enabled: true, type: 'peaking', freq_hz: 60, gain_db: 0, q: 1.0 },
        { enabled: true, type: 'lowshelf', freq_hz: 40, gain_db: 0, q: 0.707 },
        { enabled: true, type: 'highshelf', freq_hz: 100, gain_db: 0, q: 0.707 },
      ],
      compressor: null,
    });
    const listed = await originalRunBridge.call(plugin, ['schemes', '--root', bridgeRoot, '--data-root', dataRoot]);
    assert.equal(listed.schemes.length, 4, 'the four saved layouts');
    assert.deepEqual(hashes(), before);
  } finally {
    if (previousRoot === undefined) delete process.env.DSPSTUDIO_DATA_ROOT;
    else process.env.DSPSTUDIO_DATA_ROOT = previousRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
});

test('dictionaries have identical key sets and English is the default', async () => {
  const en = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'i18n', 'strings_en.json'), 'utf8'));
  const ru = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'i18n', 'strings_ru.json'), 'utf8'));
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ru).sort());
  assert.equal(ru['section.language.title'], 'Язык интерфейса');
  const { plugin } = fixture('language-default');
  stubBridge(plugin);
  const ui = await plugin.getUIConfig();
  // Native Volumio renders these sections directly. An extra wrapper section
  // would turn each real section into an unknown form row and hide all fields.
  assert.deepEqual(ui.sections.map((section) => section.id),
    ['guide', 'update', 'workbench', 'output_quality', 'setup', 'advanced_ui', 'status', 'confirm', 'diagnostics']);
  assert.equal(ui.sections[0].label, 'Getting started');
  assert.equal(ui.sections[0].content.length, 3);
  assert.equal(ui.sections[1].label, 'Language and updates');
  assert.equal(ui.sections[1].content[0].value.value, 'en');
  assert.equal(ui.sections[1].content[0].label, 'Language');
  assert.equal(ui.sections[1].onSave.method, 'languageSave');
  assert.deepEqual(ui.sections[1].content.slice(1).map((control) => [control.id, control.onClick.method]),
    [['btn_check_update', 'checkForUpdate'], ['btn_update_plugin', 'updatePlugin']]);
  assert.deepEqual(ui.sections[1].content[1].onClick,
    { type: 'plugin', endpoint: 'audio_interface/dspstudio', method: 'checkForUpdate' });
  assert.match(ui.sections[1].description, /Installed version \d+\.\d+\.\d+\. Changing the language does not change the sound\./);
  assert.equal(sectionById(ui, 'setup').label, 'Step 1. Choose the sound scheme');
  assert.equal(sectionById(ui, 'status').label, 'Step 2. Check what will play');
  assert.equal(sectionById(ui, 'confirm').label, 'Step 3. Switch on this sound');
});

test('language switch is persisted, refreshes UI, and does not invoke audio apply', async () => {
  const { plugin, configFile, root, toasts, broadcasts } = fixture('language-switch');
  const calls = stubBridge(plugin);
  await plugin.getUIConfig();
  assert.deepEqual(await plugin.languageSave({ ui_lang: 'ru' }), { ok: true, ui_lang: 'ru' });
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).ui_lang, 'ru');
  assert.equal(toasts.at(-1).message, 'Язык сохранён. Интерфейс обновлён, настройки звука не изменялись.');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(broadcasts.at(-1).channel, 'pushUiConfig');
  const ui = await plugin.getUIConfig();
  assert.equal(ui.sections[0].label, 'Коротко о начале работы');
  assert.equal(ui.sections[1].label, 'Язык и обновления');
  assert.equal(ui.sections[1].content[0].label, 'Язык');
  assert.equal(sectionById(ui, 'setup').label, 'Шаг 1. Выберите схему звука');
  assert.equal(calls.some((args) => args[0] === 'apply' || args[0] === 'preview'), false);
  assert.equal((await plugin.languageSave({ ui_lang: 'de' })).ok, false);
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).ui_lang, 'ru');

  const reloaded = new Plugin({
    coreCommand: { pluginManager: { getConfigurationFile: () => path.join(root, 'config.json') }, pushToastMessage() {}, broadcastMessage() {} },
    logger: console,
  });
  assert.equal(reloaded._lang(), 'ru');
});

test('native settings page has Play/Pause and Restart sound buttons with explicit results', async () => {
  const { plugin, toasts } = fixture('native-playback');
  stubBridge(plugin);
  const states = [
    { status: 'play', playing: true },
    { status: 'pause', playing: false },
  ];
  let toggles = 0;
  plugin._playback = {
    async toggle() {
      toggles += 1;
      return states.shift();
    },
  };
  let restarts = 0;
  plugin._audioControl = {
    async restartAudio() {
      restarts += 1;
      return { action: 'restartAudio' };
    },
  };
  const ui = await plugin.getUIConfig();
  const actions = sectionById(ui, 'workbench').content
    .filter((control) => control.onClick)
    .map((control) => [control.id, control.onClick.type, control.onClick.method]);
  assert.deepEqual(actions, [
    ['btn_play_pause', 'plugin', 'togglePlayback'],
    ['btn_restart_audio', 'plugin', 'restartAudio'],
  ]);
  assert.equal(sectionById(ui, 'workbench').content.find((control) => control.id === 'btn_play_pause').label, 'Play / Pause');

  const played = await plugin.togglePlayback();
  assert.equal(played.ok, true);
  assert.equal(played.status, 'play');
  assert.equal(played.playing, true);
  assert.equal(toggles, 1);
  assert.match(toasts.at(-1).message, /Playback started/);

  const paused = await plugin.togglePlayback();
  assert.equal(paused.ok, true);
  assert.equal(paused.status, 'pause');
  assert.equal(paused.playing, false);
  assert.equal(toggles, 2);
  assert.match(toasts.at(-1).message, /Playback paused/);

  assert.equal((await plugin.restartAudio()).ok, true);
  assert.equal(restarts, 1);
});

test('native Play/Pause reports an unavailable player instead of pretending success', async () => {
  const { plugin, toasts } = fixture('native-playback-failure');
  plugin._playback = {
    async toggle() {
      const error = new Error('Volumio player is unavailable');
      error.code = 'PLAYBACK_UNAVAILABLE';
      throw error;
    },
  };
  const result = await plugin.togglePlayback();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'PLAYBACK_UNAVAILABLE');
  assert.match(result.error.message, /unavailable/);
  assert.equal(toasts.at(-1).type, 'error');
  assert.match(toasts.at(-1).message, /Could not control playback: Volumio player is unavailable/);
});

test('native Restart sound pauses an active player and resumes only after CamillaDSP reconnects', async () => {
  const { plugin, toasts } = fixture('native-restart-playing');
  stubBridge(plugin);
  const events = [];
  let connected = true;
  let stoppedTest = null;
  plugin._workbench.restartReconnectMs = 1000;
  plugin._workbench.runtime = {
    async stopTest(reason) { stoppedTest = reason; events.push('stop-test'); },
    snapshot() { return { connected }; },
  };
  plugin._playback = {
    state: { status: 'play', playing: true },
    async getState() { return this.state; },
    async toggle() {
      const playing = !this.state.playing;
      events.push(playing ? 'play' : 'pause');
      this.state = { status: playing ? 'play' : 'pause', playing };
      return this.state;
    },
  };
  plugin._audioControl = {
    async restartAudio() {
      events.push('restart');
      connected = false;
      setTimeout(() => { connected = true; }, 25);
      return { ok: true, action: 'restartAudio' };
    },
  };

  const result = await plugin.restartAudio();
  assert.equal(result.ok, true);
  assert.equal(result.action, 'restartAudio');
  assert.equal(result.restarted, true);
  assert.equal(result.playback_paused, true);
  assert.equal(result.playback_resumed, true);
  assert.equal(result.runtime_connected, true);
  assert.deepEqual(events, ['stop-test', 'pause', 'restart', 'play']);
  assert.equal(plugin._playback.state.playing, true, 'the same queue is playing again');
  assert.equal(stoppedTest, 'restart');
  assert.equal(toasts.at(-1).type, 'success');
  assert.equal(plugin._workbench._busy, false, 'the shared operation lock is released');
});

test('native Restart sound does not restart CamillaDSP when the player will not pause', async () => {
  const { plugin, toasts } = fixture('native-restart-player-busy');
  stubBridge(plugin);
  plugin._workbench.restartReconnectMs = 0;
  let restarts = 0;
  let toggles = 0;
  plugin._playback = {
    state: { status: 'play', playing: true },
    async getState() { return this.state; },
    async toggle() { toggles += 1; return this.state; },
  };
  plugin._audioControl = { async restartAudio() { restarts += 1; } };

  const result = await plugin.restartAudio();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'AUDIO_RESTART_PLAYER_BUSY');
  assert.match(result.error.message, /CamillaDSP was not restarted/);
  assert.equal(toggles, 1);
  assert.equal(restarts, 0, 'the engine must not restart underneath an active stream');
  assert.equal(toasts.at(-1).type, 'error');
  assert.equal(plugin._workbench._busy, false);
});

test('native Restart sound warns when the engine is not connected again and does not pretend playback resumed', async () => {
  const { plugin, toasts } = fixture('native-restart-reconnect');
  stubBridge(plugin);
  const events = [];
  plugin._workbench.restartReconnectMs = 25;
  plugin._workbench.runtime = { snapshot() { return { connected: false }; }, async stopTest() {} };
  plugin._playback = {
    state: { status: 'play', playing: true },
    async getState() { return this.state; },
    async toggle() {
      const playing = !this.state.playing;
      events.push(playing ? 'play' : 'pause');
      this.state = { status: playing ? 'play' : 'pause', playing };
      return this.state;
    },
  };
  plugin._audioControl = { async restartAudio() { events.push('restart'); } };

  const result = await plugin.restartAudio();
  assert.equal(result.ok, true);
  assert.equal(result.runtime_connected, false);
  assert.equal(result.playback_paused, true);
  assert.equal(result.playback_resumed, false);
  assert.deepEqual(events, ['pause', 'restart'], 'playback is not resumed into a dead engine');
  assert.equal(toasts.at(-1).type, 'warning');
  assert.match(toasts.at(-1).message, /still reconnecting/);
});

test('native Restart sound keeps an incomplete resume visible as a warning', async () => {
  const { plugin, toasts } = fixture('native-restart-resume-failed');
  stubBridge(plugin);
  let toggles = 0;
  plugin._workbench.restartReconnectMs = 0;
  plugin._workbench.runtime = { snapshot() { return { connected: true }; }, async stopTest() {} };
  plugin._playback = {
    state: { status: 'play', playing: true },
    async getState() { return this.state; },
    async toggle() {
      toggles += 1;
      if (toggles === 1) {
        this.state = { status: 'pause', playing: false };
        return this.state;
      }
      throw Object.assign(new Error('Volumio player is unavailable'), { code: 'PLAYBACK_UNAVAILABLE' });
    },
  };
  plugin._audioControl = { async restartAudio() {} };

  const result = await plugin.restartAudio();
  assert.equal(result.ok, true);
  assert.equal(result.runtime_connected, true);
  assert.equal(result.playback_paused, true);
  assert.equal(result.playback_resumed, false);
  assert.equal(toggles, 2);
  assert.equal(toasts.at(-1).type, 'warning');
  assert.match(toasts.at(-1).message, /playback stayed paused/);
});

test('update controls follow the standard check, install and restart contract', async () => {
  const { plugin, toasts, broadcasts, configFile, root } = fixture('update-available');
  const calls = stubBridge(plugin);
  const updaterCalls = stubUpdater(plugin, { remoteVersion: '9.8.7' });
  const installed = plugin._pluginVersion();
  await plugin.getUIConfig();
  const before = fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null;

  const checked = await plugin.checkForUpdate();
  assert.deepEqual(checked, { ok: true, localVersion: installed, remoteVersion: '9.8.7', updateAvailable: true });
  assert.match(toasts.at(-1).message, /Update available: 9\.8\.7/);
  let ui = await plugin.getUIConfig();
  assert.match(sectionById(ui, 'update').description, /Latest on GitHub: 9\.8\.7\./);
  assert.equal(calls.some((args) => ['preview', 'apply', 'scheme-apply'].includes(args[0])), false);
  assert.equal(fs.existsSync(configFile) ? fs.readFileSync(configFile, 'utf8') : null, before);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(broadcasts.at(-1).channel, 'pushUiConfig');

  const updated = await plugin.updatePlugin();
  assert.deepEqual(updated, { ok: true, updated: true, version: '9.8.7', restartScheduled: true });
  assert.match(toasts.at(-1).message, /Version 9\.8\.7 is installed\. Volumio will restart automatically in 5 seconds/);
  assert.deepEqual(updaterCalls, ['check', 'update']);
  assert.equal(calls.some((args) => ['preview', 'apply', 'scheme-apply'].includes(args[0])), false);
});

test('updater reads only main, where this plugin is published', () => {
  const { plugin } = fixture('update-source');
  assert.equal(plugin._updater.repo, 'RAV62/volumio');
  assert.equal(plugin._updater.repoPath, 'plugins/dspstudio');
  assert.deepEqual(plugin._updater.branches, ['main']);
});

test('update status messages distinguish current, invalid, failed and current-file results', async () => {
  const { plugin, toasts } = fixture('update-outcomes');
  stubBridge(plugin);
  stubUpdater(plugin, { remoteVersion: plugin._pluginVersion() });
  assert.equal((await plugin.checkForUpdate()).updateAvailable, false);
  assert.match(toasts.at(-1).message, /No updates:/);

  stubUpdater(plugin, { remoteVersion: 'not-a-version' });
  const invalid = await plugin.checkForUpdate();
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'UPDATE_VERSION_INVALID');
  assert.match(toasts.at(-1).message, /Installation cancelled/);

  stubUpdater(plugin, { updateResult: { updated: false, version: plugin._pluginVersion(), restartScheduled: false } });
  const current = await plugin.updatePlugin();
  assert.equal(current.ok, true);
  assert.equal(current.updated, false);
  assert.match(toasts.at(-1).message, /All files are current/);

  stubUpdater(plugin, { updateError: 'install.sh завершился с ошибкой, файлы возвращены' });
  const failed = await plugin.updatePlugin();
  assert.equal(failed.ok, false);
  assert.match(toasts.at(-1).message, /Update failed: install\.sh завершился с ошибкой/);
  assert.equal(toasts.at(-1).type, 'error');

  stubUpdater(plugin, { checkError: 'network unavailable' });
  const offline = await plugin.checkForUpdate();
  assert.equal(offline.ok, false);
  assert.match(toasts.at(-1).message, /Could not check for updates: network unavailable/);
  assert.equal(toasts.at(-1).type, 'error');
});

test('workbench PIN: setup is mandatory, accepts manual or automatic four-digit PINs, persists and revokes sessions', async () => {
  fs.rmSync(path.join(FIXTURE, 'workbench-pin'), { recursive: true, force: true });
  const { plugin, configFile, root, toasts, broadcasts } = fixture('workbench-pin');
  const calls = stubBridge(plugin);
  let ui = await plugin.getUIConfig();
  let section = sectionById(ui, 'workbench');
  let field = section.content.find((item) => item.id === 'workbench_pin');
  assert.equal(plugin._workbenchPin(), '0000');
  assert.equal(plugin._workbenchPinReady(), false);
  assert.equal(plugin._workbench.info().pin, '');
  assert.throws(() => plugin._workbench.pair('0000'), (error) => error.code === 'PIN_SETUP_REQUIRED');
  assert.throws(() => plugin._workbench.pair('0427'), (error) => error.code === 'PIN_SETUP_REQUIRED');
  assert.equal(field.element, 'input'); assert.equal(field.type, 'password');
  assert.match(field.description, /new PIN|cannot sign in/i);
  assert.equal(field.value, '');
  assert.deepEqual(section.saveButton.data, ['pin_mode', 'workbench_pin']);
  assert.equal(section.onSave.method, 'workbenchPinSave');
  const mode = section.content.find((item) => item.id === 'pin_mode');
  assert.equal(mode.value.value, 'manual');
  assert.deepEqual(mode.options.map((item) => item.value), ['manual', 'auto']);

  for (const bad of ['', '0000', '123', '12345', '12a4', '１２３４', null]) {
    const rejected = await plugin.workbenchPinSave({ workbench_pin: { value: bad } });
    assert.equal(rejected.ok, false); assert.equal(rejected.error.code, 'INVALID_REQUEST');
    assert.equal(plugin._workbenchPin(), '0000');
    assert.equal(plugin._workbenchPinReady(), false);
    assert.match(toasts.at(-1).message, /exactly 4 digits/i);
  }
  assert.equal(fs.existsSync(configFile), false, 'an invalid PIN does not write configuration');
  const manual = await plugin.workbenchPinSave({ workbench_pin: { value: '0427' } });
  assert.equal(manual.ok, true);
  assert.equal(manual.pin_mode, 'manual');
  assert.equal(plugin._workbenchPinReady(), true);
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).workbench_pin, '0427');
  assert.equal(plugin._workbenchPin(), '0427');
  assert.equal(toasts.at(-1).type, 'success'); assert.match(toasts.at(-1).message, /PIN saved/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(broadcasts.at(-1).channel, 'pushUiConfig');
  assert.equal(calls.some((args) => args[0] === 'apply' || args[0] === 'preview'), false);
  ui = await plugin.getUIConfig();
  section = sectionById(ui, 'workbench');
  field = section.content.find((item) => item.id === 'workbench_pin');
  assert.equal(field.value, '0427');
  assert.match(field.description, /0427/);

  const existing = plugin._workbench._newSession();
  assert.equal(plugin._workbench._sessions.has(existing.session.key), true);
  assert.equal((await plugin.workbenchPinSave({ pin_mode: 'manual', workbench_pin: '9999' })).ok, true);
  assert.equal(plugin._workbench._sessions.size, 0, 'replacing the PIN revokes already-open pages');
  assert.throws(() => plugin._workbench.pair('0427'), (error) => error.code === 'INVALID_PAIR_CODE');
  const fresh = plugin._workbench.pair('9999'); assert.ok(fresh.token);
  const generated = await plugin.workbenchPinSave({ pin_mode: 'auto', workbench_pin: '' });
  assert.equal(generated.ok, true);
  assert.equal(generated.pin_mode, 'auto');
  assert.match(plugin._workbenchPin(), /^[1-9]\d{3}$/);
  assert.equal(plugin._workbenchPinReady(), true);
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).pin_mode, 'auto');
  assert.equal(plugin._workbench._sessions.size, 0, 'automatic replacement also revokes open pages');
  const automaticPin = plugin._workbenchPin();

  const reloaded = new Plugin({
    coreCommand: { pluginManager: { getConfigurationFile: () => path.join(root, 'config.json') }, pushToastMessage() {}, broadcastMessage() {} },
    logger: console,
  });
  assert.equal(reloaded._workbenchPin(), automaticPin);
  assert.equal(reloaded._workbenchPinReady(), true);

  const damaged = fixture('workbench-pin-damaged');
  fs.writeFileSync(damaged.configFile, JSON.stringify({ workbench_pin: 'not-a-pin' }));
  assert.equal(damaged.plugin._workbenchPin(), '0000', 'a damaged stored PIN falls back to the documented default');
  assert.equal(damaged.plugin._workbenchPinReady(), false, 'a damaged PIN never unlocks sign-in');
});

test('output quality persists, travels through preview and drops pending plans', async () => {
  const { plugin, configFile, toasts } = fixture('output-quality');
  const calls = stubBridge(plugin);
  let ui = await plugin.getUIConfig();
  let section = sectionById(ui, 'output_quality');
  assert.equal(section.onSave.method, 'outputQualitySave');
  assert.deepEqual(section.saveButton.data, ['output_rate', 'output_format', 'resampler_profile']);
  const field = (id) => section.content.find((item) => item.id === id);
  assert.equal(field('output_rate').value.value, 'auto');
  assert.equal(field('output_format').value.value, 'auto');
  assert.equal(field('resampler_profile').value.value, 'Balanced');
  assert.ok(field('output_rate').options.some((item) => item.value === '44100'));
  assert.ok(field('output_rate').options.some((item) => item.value === '192000'));
  assert.ok(field('output_format').options.some((item) => item.value === 'S32_LE'));
  assert.ok(field('resampler_profile').options.some((item) => item.value === 'Accurate'));

  for (const bad of [
    { output_rate: '384000', output_format: 'auto', resampler_profile: 'Balanced' },
    { output_rate: 'auto', output_format: 'FLOAT64_LE', resampler_profile: 'Balanced' },
    { output_rate: 'auto', output_format: 'auto', resampler_profile: 'Turbo' },
    {},
  ]) {
    const rejected = await plugin.outputQualitySave(bad);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error.code, 'INVALID_REQUEST');
  }
  assert.deepEqual(plugin._outputQuality(), {
    output_rate: 'auto', output_format: 'auto', resampler_profile: 'Balanced',
  });
  assert.equal(calls.some((args) => args[0] === 'apply' || args[0] === 'preview'), false);

  const saved = await plugin.outputQualitySave({
    output_rate: '44100', output_format: 'S16_LE', resampler_profile: 'Accurate',
  });
  assert.equal(saved.ok, true);
  assert.deepEqual(saved.output_quality, {
    output_rate: '44100', output_format: 'S16_LE', resampler_profile: 'Accurate',
  });
  assert.equal(toasts.at(-1).type, 'success');
  assert.deepEqual(JSON.parse(fs.readFileSync(configFile, 'utf8')).output_rate, '44100');
  ui = await plugin.getUIConfig();
  section = sectionById(ui, 'output_quality');
  assert.equal(section.content.find((item) => item.id === 'output_rate').value.value, '44100');
  assert.equal(section.content.find((item) => item.id === 'output_format').value.value, 'S16_LE');
  assert.equal(section.content.find((item) => item.id === 'resampler_profile').value.value, 'Accurate');

  const previewed = await plugin.saveAndPreview({ template_id: 'stereo_2_0' });
  assert.equal(previewed.ok, true);
  const previewCall = calls.find((args) => args[0] === 'preview');
  assert.equal(previewCall[previewCall.indexOf('--output-rate') + 1], '44100');
  assert.equal(previewCall[previewCall.indexOf('--output-format') + 1], 'S16_LE');
  assert.equal(previewCall[previewCall.indexOf('--resampler-profile') + 1], 'Accurate');
  assert.ok(plugin._pending(), 'the preview is a pending plan before quality changes');
  assert.equal((await plugin.outputQualitySave({
    output_rate: '48000', output_format: 'auto', resampler_profile: 'Fast',
  })).ok, true);
  assert.equal(plugin._pending(), null, 'changing quality invalidates an old preview');
  assert.equal(calls.some((args) => args[0] === 'apply'), false);
});

test('UI offers only matched hardware, labels the selected values, and preview is not apply', async () => {
  const { plugin, root } = fixture('preview');
  const calls = stubBridge(plugin);
  await plugin.languageSave({ ui_lang: 'ru' });
  const result = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'four_way_4_0' });
  assert.equal(result.ok, true);
  assert.equal(calls.some((args) => args[0] === 'apply'), false);
  const ui = await plugin.getUIConfig();
  const setup = sectionById(ui, 'setup');
  const profile = setup.content.find((item) => item.id === 'output_device');
  const template = setup.content.find((item) => item.id === 'template_id');
  assert.equal(setup.content.some((item) => item.id === 'card_profile'), false);
  assert.equal(profile.label, 'Устройство вывода');
  assert.equal(profile.description, 'U7 — 8 каналов · определена автоматически');
  assert.deepEqual(setup.saveButton.data, ['template_id']);
  assert.equal(setup.saveButton.label, 'Подготовить эту схему — звук не изменится');
  assert.equal(template.value.value, 'four_way_4_0');
  assert.equal(template.value.label, '4 полосы стереопарами — 8 выходов (стартовый шаблон)');
  assert.deepEqual(template.options.map((item) => item.value), ['car_personal_6_0', 'stereo_2_0', 'four_way_4_0', 'car_standard_8ch']);
  const status = sectionById(ui, 'status').content;
  assert.equal(status.find((item) => item.id === 'status_current').description, 'Сейчас играет: Стерео 2.0 — только динамики 1–2 (безопасная база).');
  assert.match(status.find((item) => item.id === 'status_plan').description, /подготовлена, но ещё не включена/);
  assert.deepEqual(status.filter((item) => item.id.startsWith('preview_route_')).map((item) => item.id),
    ['preview_route_12', 'preview_route_34', 'preview_route_56', 'preview_route_78']);
  assert.match(status.find((item) => item.id === 'preview_route_78').description, /Бас: 20–120 Гц/);
  assert.match(status.find((item) => item.id === 'preview_about').description, /а не измеренная настройка/);
  const diagnostics = sectionById(ui, 'diagnostics').content;
  assert.match(diagnostics.find((item) => item.id === 'status_preview').description, /current-active-config/);
  assert.match(diagnostics.find((item) => item.id === 'status_active').description, /transparent_stereo_8ch/);
  assert.equal(status.some((item) => item.id === 'status_preview'), false);
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'plans', result.plan_id, 'plan.json'), 'utf8'));
  assert.equal(plan.template_id, 'four_way_4_0');
  assert.equal(plan.dsp_profile_id, 'stage5_four_way_starter_v1');
  assert.equal(fs.readFileSync(path.join(root, 'plans', result.plan_id, 'candidate.yml'), 'utf8'), preview('u7-prime-super', 'four_way_4_0').candidate_yaml);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).confirm_apply, false);
});

test('standard car layout is offered explicitly, localized, and previewed without apply', async () => {
  const { plugin, root } = fixture('car-standard');
  const calls = stubBridge(plugin);
  await plugin.languageSave({ ui_lang: 'ru' });
  const result = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'car_standard_8ch' });
  assert.equal(result.ok, true);
  assert.equal(calls.some((args) => args[0] === 'apply'), false);
  const ui = await plugin.getUIConfig();
  const template = sectionById(ui, 'setup').content.find((item) => item.id === 'template_id');
  assert.equal(template.value.value, 'car_standard_8ch');
  assert.equal(template.value.label, 'Автомобиль, стандартная раскладка — 8 выходов (стартовый шаблон)');
  const status = sectionById(ui, 'status').content;
  assert.match(status.find((item) => item.id === 'preview_route_12').description, /LFmid\s*\/\s*RFmid/);
  assert.match(status.find((item) => item.id === 'preview_route_34').description, /LFtw\s*\/\s*RFtw/);
  const sub = status.find((item) => item.id === 'preview_route_56');
  assert.equal(sub.label, 'Выходы 5–6');
  assert.match(sub.description, /25–80 Гц/);
  assert.match(sub.description, /без суммирования/);
  assert.match(status.find((item) => item.id === 'preview_route_78').description, /Lrear \/ Rrear/);
  const about = status.find((item) => item.id === 'preview_about');
  assert.match(about.description, /НЕ ваша личная настройка 6\.0/);
  assert.equal(status.some((item) => item.id === 'preview_warning'), false);
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'plans', result.plan_id, 'plan.json'), 'utf8'));
  assert.equal(plan.template_id, 'car_standard_8ch');
  assert.equal(plan.dsp_profile_id, 'stage5c_car_standard_8ch_starter_v1');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).confirm_apply, false);
});

test('personal 6.0 is selectable with its own eight localized routes and never applies on preview', async () => {
  const { plugin, root } = fixture('personal-six');
  const active = catalog();
  active.active = {
    exists: true, matrix: 'stage5d_car_6_0_reference_2to8.json', dsp_profile: 'stage5d_car_6_0_reference_v1',
    rate: 48000, format: 'S16_LE', sha256: 'd'.repeat(64),
  };
  const calls = stubBridge(plugin, { catalog: active });
  await plugin.languageSave({ ui_lang: 'ru' });
  const result = await plugin.saveAndPreview({ template_id: 'car_personal_6_0' });
  assert.equal(result.ok, true);
  assert.equal(calls.some((args) => args[0] === 'apply'), false);

  const ui = await plugin.getUIConfig();
  const template = sectionById(ui, 'setup').content.find((item) => item.id === 'template_id');
  assert.equal(template.value.value, 'car_personal_6_0');
  assert.equal(template.value.label, 'Мой автомобиль 6.0 — 8 каналов (личная настройка)');
  const status = sectionById(ui, 'status').content;
  assert.equal(status.find((item) => item.id === 'status_current').description,
    'Сейчас играет: Мой автомобиль 6.0 — 8 каналов (личная настройка).');
  assert.match(status.find((item) => item.id === 'status_plan').description, /подготовлена, но ещё не включена/);
  const routes = status.filter((item) => item.id.startsWith('preview_route_'));
  assert.deepEqual(routes.map((item) => item.id),
    ['preview_route_1', 'preview_route_2', 'preview_route_3', 'preview_route_4',
      'preview_route_5', 'preview_route_6', 'preview_route_7', 'preview_route_8']);
  assert.equal(routes[0].label, 'Выход 1');
  assert.match(routes[0].description, /LFtw.*3\.44 мс.*−10 дБ/);
  assert.match(routes[1].description, /RFtw.*3\.33 мс.*−10 дБ/);
  assert.match(routes[2].description, /LFmid.*2\.19 мс.*−3 дБ/);
  assert.match(routes[3].description, /RFmid.*2\.08 мс.*−3 дБ/);
  assert.match(routes[4].description, /Lsub.*суммированный басовый сигнал/);
  assert.match(routes[5].description, /Rsub.*тот же суммированный басовый сигнал/);
  assert.match(routes[6].description, /Lrear.*выключена/);
  assert.match(routes[7].description, /Rrear.*выключена/);
  assert.match(status.find((item) => item.id === 'preview_about').description, /из проекта 6\.0/);
  assert.match(sectionById(ui, 'confirm').content.find((item) => item.id === 'confirm_state').description, /Всё готово/);

  const config = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
  assert.equal(config.card_profile, 'u7-prime-super');
  assert.equal(config.template_id, 'car_personal_6_0');
  const plan = JSON.parse(fs.readFileSync(path.join(root, 'plans', result.plan_id, 'plan.json'), 'utf8'));
  assert.equal(plan.profile_id, 'u7-prime-super');
  assert.equal(plan.template_id, 'car_personal_6_0');
  assert.equal(plan.dsp_profile_id, 'stage5d_car_6_0_reference_v1');
});

test('one card is detected automatically and an acceptance-only variant is not offered', async () => {
  const { plugin, configFile } = fixture('detect-one-card');
  const calls = stubBridge(plugin);
  const ui = await plugin.getUIConfig();
  const setup = sectionById(ui, 'setup').content;
  assert.equal(setup.some((item) => item.id === 'card_profile'), false);
  assert.equal(setup.find((item) => item.id === 'output_device').description, 'U7 — 8 channels · detected automatically');
  const template = setup.find((item) => item.id === 'template_id');
  assert.equal(template.options.some((item) => /44100/.test(item.value)), false);
  assert.equal(template.options[0].label, 'My car 6.0 — 8 channels (personal tuning)');
  assert.match(template.options[2].label, /starter template/);
  assert.equal(template.options[3].label, 'Car, standard layout — 8 outputs (starter template)');

  const result = await plugin.saveAndPreview({ template_id: 'car_personal_6_0' });
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).card_profile, 'u7-prime-super');
  const previewCall = calls.find((entry) => entry[0] === 'preview');
  assert.equal(previewCall[previewCall.indexOf('--profile') + 1], 'u7-prime-super');
  const refused = await plugin.saveAndPreview({ card_profile: 'u7-prime-super-44100', template_id: 'stereo_2_0' });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'INVALID_REQUEST');
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).card_profile, 'u7-prime-super');
  assert.equal(JSON.parse(fs.readFileSync(configFile, 'utf8')).template_id, 'car_personal_6_0');
});

test('two different playback cards stay selectable', async () => {
  const { plugin } = fixture('two-cards');
  const two = catalog();
  two.profiles.push({
    id: 'second-card', available: true, card_id: 'U2', channels: 4, device: 1,
    runtime: { busy: false, state: 'closed' },
  });
  stubBridge(plugin, { catalog: two });
  const initial = await plugin.getUIConfig();
  let setup = sectionById(initial, 'setup');
  let select = setup.content.find((item) => item.id === 'card_profile');
  assert.deepEqual(setup.saveButton.data, ['card_profile', 'template_id']);
  assert.deepEqual(select.options.map((item) => item.label), ['U7 — 8 channels', 'U2 — 4 channels']);
  assert.equal(select.value.value, 'u7-prime-super');
  const result = await plugin.saveAndPreview({ card_profile: 'second-card', template_id: 'stereo_2_0' });
  assert.equal(result.ok, true);
  setup = sectionById(await plugin.getUIConfig(), 'setup');
  select = setup.content.find((item) => item.id === 'card_profile');
  assert.equal(select.value.value, 'second-card');
  assert.equal(select.value.label, 'U2 — 4 channels');
});

test('an unavailable saved template falls back to the safe stereo baseline', async () => {
  const { plugin } = fixture('safe-fallback');
  plugin.config.template_id = 'removed_car_template';
  const customCatalog = catalog();
  customCatalog.templates = customCatalog.templates.filter((item) => item.id === 'four_way_4_0' || item.id === 'stereo_2_0');
  stubBridge(plugin, { catalog: customCatalog });
  const ui = await plugin.getUIConfig();
  const template = sectionById(ui, 'setup').content.find((item) => item.id === 'template_id');
  assert.equal(template.value.value, 'stereo_2_0');
});

test('apply requires explicit confirmation, checks candidate integrity, and records success', async () => {
  const { plugin, root, toasts } = fixture('apply');
  const calls = stubBridge(plugin);
  const p = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'stereo_2_0' });
  assert.equal(p.ok, true);
  await plugin.languageSave({ ui_lang: 'ru' });

  const refused = await plugin.applyConfirmed({ confirm_apply: false });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal(calls.some((args) => args[0] === 'apply'), false);

  const applied = await plugin.applyConfirmed({ confirm_apply: 'true' });
  assert.deepEqual(applied, { ok: true, plan_id: p.plan_id, verified_live: true });
  const applyCall = calls.find((args) => args[0] === 'apply');
  assert.deepEqual(applyCall.slice(0, 8), ['apply', '--root', process.env.DSPSTUDIO_ROOT, '--profile', 'u7-prime-super', '--template', 'stereo_2_0', '--evidence']);
  assert.match(toasts.at(-1).message, /CamillaDSP активна, backend проверил состояние/);
  const evidence = JSON.parse(fs.readFileSync(path.join(root, 'evidence', `${p.plan_id}.json`), 'utf8'));
  assert.equal(evidence.ok, true);
  assert.equal(evidence.verified_live, true);
  assert.equal(fs.existsSync(path.join(root, 'pending.json')), false);
  const ui = await plugin.getUIConfig();
  assert.match(sectionById(ui, 'diagnostics').content.find((item) => item.id === 'status_last').description, /УСПЕХ/);
  assert.match(sectionById(ui, 'status').content.find((item) => item.id === 'status_plan').description, /Схема ещё не подготовлена/);

  const duplicate = await plugin.applyConfirmed({ confirm_apply: true });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.error.code, 'NO_PENDING_PREVIEW');
});

test('modified candidate YAML is refused before any live call', async () => {
  const { plugin, root, toasts } = fixture('candidate-tamper');
  const calls = stubBridge(plugin);
  const p = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'stereo_2_0' });
  await plugin.languageSave({ ui_lang: 'ru' });
  fs.appendFileSync(path.join(root, 'plans', p.plan_id, 'candidate.yml'), 'tampered: true\n');
  const result = await plugin.applyConfirmed({ confirm_apply: true });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'CANDIDATE_CHANGED');
  assert.equal(calls.some((args) => args[0] === 'apply'), false);
  assert.match(toasts.at(-1).message, /Сохранённый YAML-кандидат был изменён/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'last-result.json'), 'utf8')).ok, false);
});

test('standard stereo starter variants show all routes and never apply on preview', async () => {
  const { plugin, root } = fixture('standard-stereo-variants');
  const live = catalog();
  live.templates.push(
    { id: 'stereo_2_1', name: 'stereo_2_1', file: 'templates/stereo_2_1.json', available: true },
    { id: 'stereo_2way_4', name: 'stereo_2way_4', file: 'templates/stereo_2way_4.json', available: true },
    { id: 'stereo_3way_6', name: 'stereo_3way_6', file: 'templates/stereo_3way_6.json', available: true },
  );
  stubBridge(plugin, { catalog: live });
  await plugin.languageSave({ ui_lang: 'ru' });
  const variants = [
    { id: 'stereo_2_1', title: 'Стерео 2.1 — 3 выхода (стартовый шаблон)', routes: 3, first: /L — левый спутник: выше 80 Гц/, last: /20–80 Гц/ },
    { id: 'stereo_2way_4', title: 'Стерео 2 полосы — 4 выхода (стартовый шаблон)', routes: 4, first: /L-Lo — левый НЧ-динамик: ниже 2000 Гц/, last: /R-Hi — правый ВЧ-динамик: выше 2000 Гц/ },
    { id: 'stereo_3way_6', title: 'Стерео 3 полосы — 6 выходов (стартовый шаблон)', routes: 6, first: /L-Mid — левый СЧ-динамик: 300–3000 Гц/, last: /R-Lo — правый НЧ-динамик: ниже 300 Гц/ },
  ];
  for (const variant of variants) {
    const result = await plugin.saveAndPreview({ template_id: variant.id });
    assert.equal(result.ok, true, `${variant.id} must preview`);
    const ui = await plugin.getUIConfig();
    const template = sectionById(ui, 'setup').content.find((item) => item.id === 'template_id');
    assert.equal(template.value.value, variant.id);
    assert.equal(template.value.label, variant.title);
    const status = sectionById(ui, 'status').content;
    const routes = status.filter((item) => item.id.startsWith('preview_route_'));
    assert.deepEqual(routes.map((item) => item.id),
      Array.from({ length: variant.routes }, (_, index) => `preview_route_${index + 1}`));
    assert.match(routes[0].description, variant.first);
    assert.match(routes.at(-1).description, variant.last);
    assert.match(status.find((item) => item.id === 'preview_about').description, /не измеренная настройка/);
    assert.equal(status.some((item) => item.id === 'preview_warning'), false);
    const plan = JSON.parse(fs.readFileSync(path.join(root, 'plans', result.plan_id, 'plan.json'), 'utf8'));
    assert.equal(plan.template_id, variant.id);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8')).confirm_apply, false);
  }
});

test('backend failure is localized, recorded, and does not claim success', async () => {
  const { plugin, root, toasts } = fixture('apply-failure');
  stubBridge(plugin, { applyError: 'ROLLBACK_FAILED' });
  const p = await plugin.saveAndPreview({ card_profile: 'u7-prime-super', template_id: 'stereo_2_0' });
  assert.equal(p.ok, true);
  await plugin.languageSave({ ui_lang: 'ru' });
  const result = await plugin.applyConfirmed({ confirm_apply: true });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'ROLLBACK_FAILED');
  assert.match(result.error.message, /не смог подтвердить полный откат/);
  assert.match(toasts.at(-1).message, /Переключение не выполнено/);
  const last = JSON.parse(fs.readFileSync(path.join(root, 'last-result.json'), 'utf8'));
  assert.equal(last.ok, false);
  assert.equal(last.code, 'ROLLBACK_FAILED');
});

test('unavailable backend produces a usable localized page and diagnostic REST status', async () => {
  const { plugin, endpoints } = fixture('unavailable');
  plugin._runBridge = async () => { throw new PluginError('BACKEND_NOT_FOUND', 'not installed'); };
  const ui = await plugin.getUIConfig();
  assert.match(sectionById(ui, 'setup').content[0].description, /Backend unavailable/);
  const status = await plugin.restStatus();
  assert.equal(status.ok, false);
  assert.equal(status.error.code, 'BACKEND_NOT_FOUND');
  plugin.onStart();
  assert.deepEqual(endpoints, [{ endpoint: 'dspstudio/status', type: 'audio_interface', name: 'dspstudio', method: 'restStatus' }]);
});

const bundledKewFile = path.resolve(__dirname, '..', 'plugins', 'dspstudio', 'node_modules', 'kew', 'kew.js');
test('installed package uses its declared kew dependency, not a Volumio core path', { skip: !fs.existsSync(bundledKewFile) && 'run npm ci in the plugin directory' }, async () => {
  const kew = require(bundledKewFile);
  const { plugin } = fixture('bundled-kew');
  const started = plugin.onStart();
  assert.equal(kew.isPromise(started), true);
  await started;
  assert.equal(kew.isPromise(plugin.getUIConfig()), true);
  assert.equal(kew.isPromise(plugin.onStop()), true);
});
