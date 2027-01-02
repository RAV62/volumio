'use strict';

// Workbench API tests use an in-memory bridge. No ALSA, CamillaDSP, root unit
// or real audio state is touched; the real bridge is exercised by Python tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { WorkbenchServer } = require('../plugins/dspstudio/workbench-server.js');

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const clone = (value) => JSON.parse(JSON.stringify(value));
function output(number, extra) {
  return Object.assign({ output: number, enabled: false, name: '', source: null, range: { kind: 'full' }, gain_db: 0, delay_ms: 0, inverted: false }, extra || {});
}
function stereo() {
  return {
    schema: 'dspstudio.volumio.personal_scheme.v1', name: 'Комната', note: 'Заметка', base: { kind: 'builtin', id: 'stereo_2_0' },
    outputs: [output(1, { enabled: true, name: 'LF', source: 'L' }), output(2, { enabled: true, name: 'RF', source: 'R' }), ...[3, 4, 5, 6, 7, 8].map((n) => output(n))],
  };
}
function backend(options) {
  const settings = options || {};
  let sequence = 2;
  const schemes = new Map();
  const attempts = [];
  const calls = [];
  let activeHash = sha('old-active');
  let delayApply = false;
  let nextApplyError = null;
  function makeView(id, rev, scheme) { return { id, current_revision: rev, revision: { revision: rev, scheme: clone(scheme), created_utc: '2026-12-30T10:00:00Z' } }; }
  function store(id, view) { schemes.set(id, { view, history: [] }); return view; }
  const first = store('sch_existing1', makeView('sch_existing1', 1, stereo()));
  const plugin = {
    _lang: () => 'ru',
    _t: (key) => key === 'my.defaultName' ? 'Моя схема' : 'Заметка',
    _errorText: (error) => (error && error.message) || 'ошибка',
    _usableProfiles: (catalog) => catalog.profiles.filter((item) => item.available),
    config: { ui_lang: 'ru', workbench_pin: '4826', pin_initialized: true, pin_mode: 'manual' },
    _ensureConfig() {},
    _saveConfig() {},
    _log: () => {},
    _pushUI: () => {},
    async _runBridge(args, opts) {
      calls.push({ args: clone(args), elevated: Boolean(opts && opts.elevated), hasInput: Boolean(opts && opts.input) });
      const command = args[0];
      const at = (name) => args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined;
      const record = schemes.get(at('--scheme-id'));
      const fail = (code, message) => { const e = new Error(message); e.code = code; throw e; };
      if (command === 'catalog') return {
        profiles: [{ id: 'u7-prime-super', available: true, card_id: 'U7', channels: 8, device: 0, description: 'card' }, { id: 'hidden', available: false, card_id: 'No', channels: 2 }],
        templates: [{ id: 'stereo_2_0', available: true, title: 'Stereo', matrix: 'stereo_2_0.json' }, { id: 'four_way_4_0', available: true, title: 'Four', matrix: 'four_way_4_0.json' }],
        active: { exists: true, matrix: 'stereo_2_0.json', dsp_profile: 'stereo_2_0' }, service: { active_state: 'active' },
      };
      if (command === 'schemes') return { schemes: [...schemes.values()].map((entry) => ({
        id: entry.view.id, name: entry.view.revision.scheme.name, current_revision: entry.view.current_revision,
        base: entry.view.revision.scheme.base,
        enabled_outputs: entry.view.revision.scheme.outputs.filter((item) => item.enabled).map((item) => item.output),
      })) };
      if (command === 'scheme-history') return { attempts: clone(attempts), total: attempts.length };
      if (command === 'scheme-get') {
        if (!record) fail('SCHEME_NOT_FOUND', 'not found');
        const revision = at('--revision') ? Number(at('--revision')) : record.view.current_revision;
        const old = record.history.find((entry) => entry.revision === revision);
        return old ? makeView(record.view.id, revision, old.scheme) : clone(record.view);
      }
      if (command === 'scheme-draft') {
        const template = at('--template');
        if (template !== 'stereo_2_0' && template !== 'four_way_4_0') fail('INVALID_REQUEST', 'unknown template');
        return { scheme: Object.assign(stereo(), { name: 'Черновик', note: '', base: { kind: 'builtin', id: template } }), omitted_filters: [] };
      }
      if (command === 'scheme-create') {
        const id = `sch_new${sequence++}`;
        const scheme = clone(opts.input);
        if (!scheme.name) fail('INVALID_REQUEST', 'name required');
        return clone(store(id, makeView(id, 1, scheme)));
      }
      if (command === 'scheme-update') {
        if (!record) fail('SCHEME_NOT_FOUND', 'not found');
        const expected = Number(at('--expected-revision'));
        if (expected !== record.view.current_revision) { const e = new Error('revision conflict'); e.code = 'SCHEME_REVISION_CONFLICT'; throw e; }
        if (opts.input.base !== undefined || opts.input.schema !== undefined) { if (opts.input.base && JSON.stringify(opts.input.base) !== JSON.stringify(record.view.revision.scheme.base)) fail('INVALID_REQUEST', 'base tampering'); }
        record.history.push({ revision: record.view.current_revision, scheme: clone(record.view.revision.scheme) });
        const revision = expected + 1;
        record.view = makeView(record.view.id, revision, opts.input);
        return clone(record.view);
      }
      if (command === 'scheme-delete') {
        if (!record) fail('SCHEME_NOT_FOUND', 'not found');
        const expected = Number(at('--expected-revision'));
        if (expected !== record.view.current_revision) fail('SCHEME_REVISION_CONFLICT', 'revision conflict');
        schemes.delete(record.view.id);
        return { schema: 'dspstudio.volumio.scheme_deleted.v1', id: record.view.id, name: record.view.revision.scheme.name, revision: expected };
      }
      if (command === 'scheme-export') {
        if (!record) fail('SCHEME_NOT_FOUND', 'not found');
        const scheme = clone(record.view.revision.scheme);
        scheme.base = { kind: 'builtin', id: record.view.revision.scheme.base.id };
        return { ok: true, schema: 'dspstudio.scheme_export.v1', exported_at: '2027-01-01T10:00:00Z', scheme };
      }
      if (command === 'scheme-import') {
        const value = opts && opts.input;
        if (!value || typeof value !== 'object' || Array.isArray(value)
          || JSON.stringify(Object.keys(value).sort()) !== JSON.stringify(['exported_at', 'schema', 'scheme'])
          || value.schema !== 'dspstudio.scheme_export.v1' || typeof value.exported_at !== 'string'
          || !value.scheme || typeof value.scheme !== 'object' || Array.isArray(value.scheme)
          || !value.scheme.base || value.scheme.base.kind !== 'builtin'
          || !value.scheme.name || !Array.isArray(value.scheme.outputs)) fail('SCHEME_IMPORT_INVALID', 'not a DSP Studio single-scheme export');
        const id = `sch_new${sequence++}`;
        return { ok: true, ...clone(store(id, makeView(id, 1, value.scheme))) };
      }
      if (command === 'scheme-preview') {
        if (!record) fail('NO_PERSONAL_SCHEME', 'not found');
        const revision = Number(at('--revision'));
        if (revision !== record.view.current_revision) fail('PLAN_STALE', 'not current');
        const fingerprint = sha(JSON.stringify({ activeHash, id: record.view.id, revision, scheme: record.view.revision.scheme }));
        return {
          schema: 'dspstudio.volumio.scheme_preview.v1', ok: true, profile_id: at('--profile'), scheme_id: record.view.id, revision,
          current_revision: record.view.current_revision, is_current: true, card: { card_id: 'U7', device: 0 }, selected: { rate: 48000, format: 'S32_LE' },
          preview_basis: 'profile-default', inputs: { active_config: activeHash }, dsp_profile_id: `user_${record.view.id}_r${revision}`,
          candidate_yaml: 'SECRET_YAML_SHOULD_NOT_LEAVE_THE_SERVER', candidate_sha256: sha('candidate'), fingerprint,
        };
      }
      if (command === 'scheme-apply') {
        if (nextApplyError) { const item = nextApplyError; nextApplyError = null; fail(item.code, item.message); }
        if (delayApply) await new Promise((resolve) => setTimeout(resolve, 30));
        const id = at('--scheme-id'); const rev = Number(at('--revision')); const entry = schemes.get(id);
        if (!opts.elevated) fail('NEEDS_ROOT', 'must be elevated');
        if (!entry || rev !== entry.view.current_revision) fail('PLAN_STALE', 'changed');
        const current = sha(JSON.stringify({ activeHash, id, revision: rev, scheme: entry.view.revision.scheme }));
        if (at('--expected-fingerprint') !== current) fail('PLAN_STALE', 'fingerprint mismatch');
        const previous = activeHash; activeHash = sha(`applied-${id}-${rev}-${activeHash}`); delayApply = false;
        attempts.unshift({ id: `a${attempts.length + 1}`, timestamp_utc: '2026-12-30T10:05:00Z', scheme_id: id, scheme_name: entry.view.revision.scheme.name, revision: rev, ok: true, verified_live: true, previous_scheme: { name: 'Прежняя', revision: 1 } });
        return { ok: true, verified_live: true, history: { id: 'full-history-entry' } };
      }
      throw new Error(`unexpected bridge command ${command}`);
    },
  };
  return { plugin, schemes, attempts, calls, first, setDelay: (value) => { delayApply = value; }, setApplyError: (value) => { nextApplyError = value; }, getActiveHash: () => activeHash };
}

async function request(server, method, route, body, options) {
  const settings = options || {};
  const headers = Object.assign({ Accept: 'application/json' }, settings.headers || {});
  if (settings.cookie) headers.Cookie = settings.cookie;
  if (settings.csrf) headers['X-DSPStudio-CSRF'] = settings.csrf;
  if (settings.origin) headers.Origin = settings.origin;
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = settings.contentType || 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await fetch(`http://127.0.0.1:${server.port}${route}`, { method, headers, body: payload, redirect: 'manual' });
  const text = await response.text();
  let json = null; try { json = JSON.parse(text); } catch (_) {}
  return { status: response.status, headers: response.headers, json, text };
}

test('workbench: local PIN sign-in, CSRF, immutable save guard, preview without YAML, one-use confirmed apply', async (t) => {
  const fake = backend();
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0, root: '/trusted', stateRoot: '/state', dataRoot: '/data', historyRoot: '/history' });
  await server.start();
  t.after(() => server.stop());
  assert.equal(server.info().running, true);
  assert.equal(server.info().pin, '4826'); assert.equal(server.info().defaultPin, false);
  assert.equal(server.info().pinReady, true); assert.equal(server.info().pinMode, 'manual');

  const home = await request(server, 'GET', '/');
  assert.equal(home.status, 200); assert.match(home.text, /id="screen-pair"/); assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal((await request(server, 'GET', '/workbench.js')).status, 200);
  assert.equal((await request(server, 'GET', '/workbench.css')).status, 200);
  assert.equal((await request(server, 'GET', '/favicon.svg')).status, 200);
  assert.equal((await request(server, 'GET', '/server.js')).status, 404);
  assert.equal((await request(server, 'GET', '/../workbench-server.js')).status, 404);
  assert.equal((await request(server, 'GET', '/api/state')).status, 401);
  assert.equal((await request(server, 'GET', '/api/state')).json.language, 'ru');

  const wrong = await request(server, 'POST', '/api/pair', { code: '9999' });
  assert.equal(wrong.status, 401); assert.equal(wrong.json.error.code, 'INVALID_PAIR_CODE');
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  assert.equal(paired.status, 200); assert.match(paired.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const firstCookie = paired.headers.get('set-cookie').split(';')[0];
  assert.equal((await request(server, 'GET', '/api/state', undefined, { cookie: firstCookie })).status, 200);
  assert.equal((await request(server, 'GET', '/api/state')).status, 401);
  assert.equal((await request(server, 'POST', '/api/pair', { code: '4826' })).status, 200, 'the same password may sign in another browser');

  // Replacing the PIN takes effect immediately and revokes pages opened with the old one.
  fake.plugin.config.workbench_pin = '3719';
  server.invalidateSessions();
  assert.equal(server.info().pin, '3719'); assert.equal(server.info().defaultPin, false);
  assert.equal((await request(server, 'GET', '/api/state', undefined, { cookie: firstCookie })).status, 401);
  assert.equal((await request(server, 'POST', '/api/pair', { code: '4826' })).status, 401, 'old password rejected');
  assert.equal((await request(server, 'POST', '/api/pair', { code: '37191' })).status, 401, 'only four digits accepted');
  const signedIn = await request(server, 'POST', '/api/pair', { code: '3719' });
  assert.equal(signedIn.status, 200);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0]; const csrf = signedIn.json.csrf_token;
  assert.doesNotMatch(home.text + signedIn.text, /3719/, 'static login page and API responses do not embed a custom password');

  const state = await request(server, 'GET', '/api/state', undefined, { cookie });
  assert.equal(state.json.csrf_token, csrf); assert.equal(state.json.state.catalog.data.activeName, 'Stereo'); assert.equal(state.json.state.history.attempts.length, 0);
  const catalogCall = fake.calls.find((call) => call.args[0] === 'catalog');
  assert.deepEqual(catalogCall.args, ['catalog', '--root', '/trusted', '--state-root', '/state'],
    'catalog must use the trusted-state argument set, not the personal-scheme --data-root');
  const listCall = fake.calls.find((call) => call.args[0] === 'schemes');
  assert.deepEqual(listCall.args, ['schemes', '--root', '/trusted', '--data-root', '/data']);
  assert.doesNotMatch(state.text, /SECRET_YAML/);

  assert.equal((await request(server, 'POST', '/api/open', { id: 'sch_existing1' }, { cookie })).status, 403, 'missing CSRF');
  assert.equal((await request(server, 'POST', '/api/open', { id: 'sch_existing1' }, { cookie, csrf, origin: 'http://evil.example' })).status, 403, 'cross-origin');
  assert.equal((await request(server, 'POST', '/api/open', { id: 'sch_existing1' }, { cookie, csrf, contentType: 'text/plain' })).status, 415);
  const opened = await request(server, 'POST', '/api/open', { id: 'sch_existing1' }, { cookie, csrf });
  assert.equal(opened.status, 200); assert.equal(opened.json.view.revision.revision, 1);

  const created = await request(server, 'POST', '/api/create', { base_id: 'four_way_4_0' }, { cookie, csrf });
  assert.equal(created.status, 200); const id = created.json.view.id; assert.equal(created.json.view.revision.revision, 1);
  assert.equal(created.json.view.revision.scheme.name, 'Моя схема');
  assert.equal(fake.calls.some((call) => call.args[0] === 'scheme-apply'), false);

  const tampered = clone(created.json.view.revision.scheme);
  tampered.name = 'Новая комната'; tampered.outputs[2].enabled = true; tampered.outputs[2].name = 'Саб'; tampered.outputs[2].source = 'sum'; tampered.outputs[2].range = { kind: 'lowpass', high_hz: 120 }; tampered.outputs[2].gain_db = -3.5; tampered.outputs[2].delay_ms = 0.5; tampered.outputs[2].inverted = true;
  tampered.schema = 'evil.schema'; tampered.base = { kind: 'builtin', id: 'stereo_2_0' };
  const saved = await request(server, 'POST', '/api/save', { id, expected_revision: 1, scheme: tampered }, { cookie, csrf });
  assert.equal(saved.status, 200); assert.equal(saved.json.view.revision.revision, 2);
  assert.equal(saved.json.view.revision.scheme.schema, 'dspstudio.volumio.personal_scheme.v1');
  assert.equal(saved.json.view.revision.scheme.base.id, 'four_way_4_0', 'provenance is copied from the stored revision, not the browser');
  assert.equal((await request(server, 'POST', '/api/save', { id, expected_revision: 1, scheme: tampered }, { cookie, csrf })).status, 409, 'stale save refused');

  const preview = await request(server, 'POST', '/api/preview', { id, revision: 2 }, { cookie, csrf });
  assert.equal(preview.status, 200); assert.equal(preview.json.preview.revision, 2);
  const previewCall = fake.calls.find((call) => call.args[0] === 'scheme-preview');
  for (const pair of [['--root', '/trusted'], ['--state-root', '/state'], ['--data-root', '/data'], ['--profile', 'u7-prime-super']]) assert.equal(previewCall.args[previewCall.args.indexOf(pair[0]) + 1], pair[1]);
  assert.equal(preview.json.preview.candidate_yaml, undefined); assert.doesNotMatch(preview.text, /SECRET_YAML/);
  assert.equal(preview.json.preview.preview_basis, 'profile-default'); assert.match(preview.json.confirm_token, /^[A-Za-z0-9_-]+$/);
  assert.equal((await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: 'wrong' }, { cookie, csrf })).status, 409);
  assert.equal((await request(server, 'POST', '/api/apply', { confirmed: false, confirm_token: preview.json.confirm_token }, { cookie, csrf })).status, 409);
  assert.equal(fake.calls.some((call) => call.args[0] === 'scheme-apply'), false, 'a refused confirmation never reaches the backend');

  // Saving invalidates an older plan before apply can use it.
  const secondSave = await request(server, 'POST', '/api/save', { id, expected_revision: 2, scheme: saved.json.view.revision.scheme }, { cookie, csrf });
  assert.equal(secondSave.status, 200); assert.equal(secondSave.json.view.revision.revision, 3);
  const revoked = await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: preview.json.confirm_token }, { cookie, csrf });
  assert.equal(revoked.status, 409); assert.equal(revoked.json.error.code, 'NO_PENDING_PREVIEW');
  assert.equal(fake.calls.some((call) => call.args[0] === 'scheme-apply'), false);

  const fresh = await request(server, 'POST', '/api/preview', { id, revision: 3 }, { cookie, csrf }); assert.equal(fresh.status, 200);
  const applied = await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: fresh.json.confirm_token }, { cookie, csrf });
  assert.equal(applied.status, 200); assert.equal(applied.json.verified_live, true); assert.equal(applied.json.revision, 3);
  const applyCalls = fake.calls.filter((call) => call.args[0] === 'scheme-apply'); assert.equal(applyCalls.length, 1);
  const applyArgs = applyCalls[0].args; assert.equal(applyCalls[0].elevated, true);
  for (const pair of [['--profile', 'u7-prime-super'], ['--scheme-id', id], ['--revision', '3'], ['--root', '/trusted'], ['--state-root', '/state'], ['--data-root', '/data'], ['--history-root', '/history']]) assert.equal(applyArgs[applyArgs.indexOf(pair[0]) + 1], pair[1]);
  assert.match(applyArgs[applyArgs.indexOf('--expected-fingerprint') + 1], /^[0-9a-f]{64}$/);
  assert.equal((await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: fresh.json.confirm_token }, { cookie, csrf })).status, 409, 'token is strictly one use');
  assert.equal(fake.calls.filter((call) => call.args[0] === 'scheme-apply').length, 1);
  const after = await request(server, 'GET', '/api/state', undefined, { cookie });
  assert.equal(after.json.state.history.attempts.length, 1); assert.equal(after.json.state.history.attempts[0].scheme_id, id);

  // Two simultaneous confirmations from the same page: one claim, one switch.
  const next = await request(server, 'POST', '/api/save', { id, expected_revision: 3, scheme: Object.assign(clone(secondSave.json.view.revision.scheme), { name: 'Ещё ревизия' }) }, { cookie, csrf });
  assert.equal(next.status, 200); fake.setDelay(true);
  const nextPreview = await request(server, 'POST', '/api/preview', { id, revision: 4 }, { cookie, csrf }); assert.equal(nextPreview.status, 200);
  const [firstClick, secondClick] = await Promise.all([
    request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: nextPreview.json.confirm_token }, { cookie, csrf }),
    request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: nextPreview.json.confirm_token }, { cookie, csrf }),
  ]);
  assert.deepEqual([firstClick.status, secondClick.status].sort(), [200, 409]);
  assert.equal(fake.calls.filter((call) => call.args[0] === 'scheme-apply').length, 2, 'exactly one apply per confirmation');
  const onceMore = await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: fresh.json.confirm_token }, { cookie, csrf });
  assert.equal(onceMore.status, 409);

  assert.equal((await request(server, 'POST', '/api/language', { language: 'en' }, { cookie, csrf })).status, 200);
  assert.equal((await request(server, 'POST', '/api/language', { language: 'de' }, { cookie, csrf })).status, 400);
  assert.equal((await request(server, 'POST', '/api/logout', {}, { cookie, csrf })).status, 200);
  assert.equal((await request(server, 'GET', '/api/state', undefined, { cookie })).status, 401);
});

test('workbench: a scheme switch fades out before apply and always restores after success or failure', async (t) => {
  const fake = backend();
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0, root: '/trusted', stateRoot: '/state', dataRoot: '/data', historyRoot: '/history' });
  await server.start(); t.after(() => server.stop());
  const events = [];
  let beginError = null;
  let finishError = null;
  // The server contract is tested here; real fader commands and retries are
  // covered by test_workbench_runtime.js.
  server.runtime = {
    async stop() {},
    async stopTest() { events.push('stop-test'); },
    async beginSchemeFade() { events.push('fade-out'); if (beginError) throw beginError; return { volume: -11 }; },
    async finishSchemeFade(fade) { events.push(`fade-in:${fade.volume}`); if (finishError) throw finishError; },
  };
  const original = fake.plugin._runBridge;
  fake.plugin._runBridge = async function (args, opts) {
    if (args[0] === 'scheme-apply') events.push('apply');
    return original(args, opts);
  };
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  const csrf = paired.json.csrf_token;
  async function apply() {
    const preview = await request(server, 'POST', '/api/preview', { id: 'sch_existing1', revision: 1 }, { cookie, csrf });
    assert.equal(preview.status, 200);
    return request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: preview.json.confirm_token }, { cookie, csrf });
  }

  events.length = 0;
  assert.equal((await apply()).status, 200);
  assert.deepEqual(events, ['stop-test', 'fade-out', 'apply', 'fade-in:-11']);

  events.length = 0;
  fake.setApplyError({ code: 'CAMILLA_UNAVAILABLE', message: 'switch failed' });
  const failed = await apply();
  assert.equal(failed.status, 502);
  assert.equal(failed.json.error.code, 'CAMILLA_UNAVAILABLE');
  assert.deepEqual(events, ['stop-test', 'fade-out', 'apply', 'fade-in:-11'], 'a failed switch must still try to restore the old volume');

  events.length = 0;
  finishError = new Error('CamillaDSP did not accept the volume restore');
  finishError.code = 'FADE_RESTORE_FAILED';
  const silent = await apply();
  assert.equal(silent.status, 502);
  assert.equal(silent.json.error.code, 'FADE_RESTORE_FAILED', 'a successful switch with failed fade-in is never reported as success');
  assert.deepEqual(events, ['stop-test', 'fade-out', 'apply', 'fade-in:-11']);
  finishError = null;

  events.length = 0;
  beginError = new Error('Main fader unavailable');
  beginError.code = 'FADER_UNAVAILABLE';
  const fallback = await apply();
  assert.equal(fallback.status, 200, 'a missing runtime fade does not block the guarded apply or recovery');
  assert.deepEqual(events, ['stop-test', 'fade-out', 'apply'], 'without a successful fade-out there must be no blind fade-in');
  beginError = null;
});

test('workbench: factory PIN and unconfigured sign-in are locked until a new PIN is set', async (t) => {
  const fake = backend();
  fake.plugin.config.workbench_pin = '0000';
  fake.plugin.config.pin_initialized = false;
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0 });
  await server.start(); t.after(() => server.stop());
  assert.equal(server.info().pinReady, false);
  assert.equal(server.info().pin, '', 'an unconfigured PIN is never disclosed');
  for (const code of ['0000', '4826']) {
    const blocked = await request(server, 'POST', '/api/pair', { code });
    assert.equal(blocked.status, 401);
    assert.equal(blocked.json.error.code, 'PIN_SETUP_REQUIRED');
  }
  fake.plugin.config.workbench_pin = '5931';
  fake.plugin.config.pin_initialized = true;
  fake.plugin.config.pin_mode = 'auto';
  assert.equal(server.info().pinReady, true);
  assert.equal(server.info().pin, '5931');
  assert.equal(server.info().pinMode, 'auto');
  assert.equal((await request(server, 'POST', '/api/pair', { code: '4826' })).status, 401);
  assert.equal((await request(server, 'POST', '/api/pair', { code: '5931' })).status, 200);
});

test('workbench: PIN throttles guesses and sessions expire', async (t) => {
  const fake = backend();
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0, sessionTtlMs: 60, pairFailureWindowMs: 250 });
  await server.start(); t.after(() => server.stop());
  for (let i = 0; i < 5; i += 1) {
    const result = await request(server, 'POST', '/api/pair', { code: '9999' });
    assert.equal(result.status, 401);
  }
  assert.equal((await request(server, 'POST', '/api/pair', { code: '4826' })).status, 429, 'throttled even with the right password');
  // Keep the failure window comfortably above loopback request latency so
  // this test checks the throttle rather than how fast the runner is.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' }); assert.equal(paired.status, 200);
  const cookie = paired.headers.get('set-cookie').split(';')[0];
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal((await request(server, 'GET', '/api/state', undefined, { cookie })).status, 401, 'expired session cookie rejected');
});

test('workbench: scheme deletion requires current revision and explicit confirmation, then drops previews', async (t) => {
  const fake = backend();
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0, root: '/trusted', stateRoot: '/state', dataRoot: '/data', historyRoot: '/history' });
  await server.start(); t.after(() => server.stop());
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const auth = { cookie: paired.headers.get('set-cookie').split(';')[0], csrf: paired.json.csrf_token };
  const id = fake.first.id;
  const preview = await request(server, 'POST', '/api/preview', { id, revision: 1 }, auth);
  assert.equal(preview.status, 200);
  assert.equal((await request(server, 'POST', '/api/delete', { id, expected_revision: 1 }, { cookie: auth.cookie })).status, 403, 'missing CSRF');
  const refused = await request(server, 'POST', '/api/delete', { id, expected_revision: 1, confirmed: false }, auth);
  assert.equal(refused.status, 409);
  assert.equal(refused.json.error.code, 'CONFIRMATION_REQUIRED');
  assert.equal((await request(server, 'POST', '/api/delete', { id, expected_revision: 0, confirmed: true }, auth)).status, 400);
  assert.equal((await request(server, 'POST', '/api/delete', { id: 'sch_missing', expected_revision: 1, confirmed: true }, auth)).status, 404);
  assert.equal(fake.calls.filter((call) => call.args[0] === 'scheme-delete').length, 0);

  const deleted = await request(server, 'POST', '/api/delete', { id, expected_revision: 1, confirmed: true }, auth);
  assert.equal(deleted.status, 200, deleted.text);
  assert.equal(deleted.json.deleted.id, id);
  assert.equal(deleted.json.deleted.revision, 1);
  assert.equal(fake.schemes.has(id), false);
  assert.equal(fake.calls.filter((call) => call.args[0] === 'scheme-delete').length, 1);
  assert.equal((await request(server, 'POST', '/api/apply', { confirmed: true, confirm_token: preview.json.confirm_token }, auth)).status, 409,
    'a preview for a deleted scheme cannot be applied');
  assert.equal(fake.calls.some((call) => call.args[0] === 'scheme-apply'), false);
  assert.equal((await request(server, 'POST', '/api/delete', { id, expected_revision: 1, confirmed: true }, auth)).status, 404, 'already deleted');
  assert.equal((await request(server, 'GET', '/api/state', undefined, auth)).json.state.schemes.schemes.length, 0);
});

test('workbench: export gives one clean portable envelope and import adds a scheme without touching sound', async (t) => {
  const fake = backend();
  const server = new WorkbenchServer(fake.plugin, { host: '127.0.0.1', port: 0, root: '/trusted', stateRoot: '/state', dataRoot: '/data', historyRoot: '/history' });
  await server.start(); t.after(() => server.stop());
  const paired = await request(server, 'POST', '/api/pair', { code: '4826' });
  const auth = { cookie: paired.headers.get('set-cookie').split(';')[0], csrf: paired.json.csrf_token };
  const id = fake.first.id;
  const hashBefore = fake.getActiveHash();
  assert.equal((await request(server, 'POST', '/api/scheme-export', { id }, { cookie: auth.cookie })).status, 403);
  assert.equal((await request(server, 'POST', '/api/scheme-import', { export: {} }, { cookie: auth.cookie })).status, 403);
  const exported = await request(server, 'POST', '/api/scheme-export', { id }, auth);
  assert.equal(exported.status, 200, exported.text);
  assert.deepEqual(Object.keys(exported.json.export).sort(), ['exported_at', 'schema', 'scheme']);
  assert.equal(exported.json.export.schema, 'dspstudio.scheme_export.v1');
  assert.equal(exported.json.export.scheme.name, 'Комната');
  assert.deepEqual(exported.json.export.scheme.base, { kind: 'builtin', id: 'stereo_2_0' });
  assert.doesNotMatch(JSON.stringify(exported.json.export), new RegExp(id));
  assert.deepEqual(fake.calls.filter((call) => call.args[0] === 'scheme-export').map((call) => call.args), [['scheme-export', '--root', '/trusted', '--data-root', '/data', '--scheme-id', id]]);
  // The real CLI wraps successful responses in ok:true. Downloading that
  // wrapper would produce a file that the strict importer must refuse.
  assert.equal(('ok' in exported.json.export), false);
  const portable = exported.json.export;
  const invalid = await request(server, 'POST', '/api/scheme-import', { export: { ...portable, schema: 'dspstudio.scheme_export.v2' } }, auth);
  assert.equal(invalid.status, 400);
  assert.equal(invalid.json.error.code, 'SCHEME_IMPORT_INVALID');
  assert.equal((await request(server, 'POST', '/api/scheme-import', { export: '<SigmaStudio/>' }, auth)).status, 400);
  assert.equal(fake.schemes.size, 1);
  assert.equal(fake.calls.filter((call) => call.args[0] === 'scheme-import').length, 1, 'only the object envelope reaches validation; raw XML is refused locally');

  const imported = await request(server, 'POST', '/api/scheme-import', { export: portable }, auth);
  assert.equal(imported.status, 200, imported.text);
  assert.notEqual(imported.json.view.id, id);
  assert.equal(imported.json.view.current_revision, 1);
  assert.equal(imported.json.view.revision.revision, 1);
  assert.equal(imported.json.view.revision.scheme.name, portable.scheme.name);
  assert.equal(fake.schemes.size, 2);
  assert.equal(fake.schemes.has(id), true);
  assert.equal(fake.schemes.get(id).view.current_revision, 1);
  const call = fake.calls.find((item) => item.args[0] === 'scheme-import');
  assert.equal(call.hasInput, true);
  assert.equal(fake.calls.filter((item) => item.args[0] === 'scheme-import').length, 2);
  assert.equal(fake.getActiveHash(), hashBefore);
  assert.equal(fake.attempts.length, 0);
  assert.equal(fake.calls.some((item) => item.args[0] === 'scheme-apply' || item.args[0] === 'scheme-preview'), false);
  const state = await request(server, 'GET', '/api/state', undefined, auth);
  assert.equal(state.json.state.schemes.schemes.length, 2);
  assert.equal((await request(server, 'POST', '/api/scheme-export', { id: '../outside' }, auth)).status, 400);
});

test('workbench: files are self-contained and installable; no remote assets or inline scripts', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'no inline scripts');
  assert.doesNotMatch(html, /\sstyle=/i, 'no inline style attributes under strict CSP');
  assert.doesNotMatch(html, /https?:\/\//i, 'no remote assets or links');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  assert.doesNotMatch(js, /\b(innerHTML|outerHTML|document\.write|eval\s*\(|new Function)\b/, 'all dynamic values are DOM text nodes');
  assert.doesNotMatch(js, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/i, 'no external service calls');
  const install = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'install.sh'), 'utf8');
  assert.match(install, /workbench-server\.js/);
  assert.match(install, /workbench/);
  assert.ok(fs.statSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench-server.js')).isFile());
});

test('workbench: response graph exposes the same Save and Cancel actions as the footer', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  const graph = html.slice(html.indexOf('<section class="graph-card"'), html.indexOf('</section>', html.indexOf('<section class="graph-card"')));
  assert.match(graph, /id="graph-cancel"[^>]*data-i18n="cancelChanges"[^>]*disabled/);
  assert.match(graph, /id="graph-save"[^>]*data-i18n="save"[^>]*disabled/);
  assert.match(js, /\$\('graph-cancel'\)\.disabled = cancelBlocked;/);
  assert.match(js, /\$\('graph-save'\)\.disabled = saveBlocked;/);
  assert.match(js, /\$\('graph-save'\)\.addEventListener\('click', saveDraft\);/);
  assert.match(js, /\$\('graph-cancel'\)\.addEventListener\('click', discardDraftChanges\);/);
  assert.match(css, /\.graph-actions\s*\{/);
});

test('workbench: signal cards keep gain and delay together below the range', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.css'), 'utf8');
  // An expanded active-range pill used to push only the delay onto a third row
  // on outputs 1 and 2. Reserving the first row for the range keeps both
  // numeric chips visible on every channel.
  assert.match(css, /\.signal-chip\.range\s*\{[^}]*flex:\s*0\s+0\s+100%/);
  assert.match(css, /\.signal-input-actions\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)[^}]*gap:\s*4px/);
});

test('workbench: an output click always selects it for the visible inspector', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  // One click on a signal card selects the channel and edits it in the right
  // panel. There is no second toggle, extra Tune button or close control.
  assert.doesNotMatch(js, /signal-action-label|signal-action-chevron/);
  assert.doesNotMatch(js, /signal-tune|data-live-tune|liveIcon\('tune'\)|liveIcon\('collapse'\)|inspectorOpen|syncInspectorVisibility|closeInspector|mobile-collapsed|inspector-closed|collapseOutput|editOutput/);
  assert.doesNotMatch(js, /if \(n === A\.selected/);
  assert.match(js, /function selectOutput\(n\) \{[\s\S]*?A\.selected = n;[\s\S]*?renderInspector\(\); updateFooter\(\);/);
  assert.match(js, /'aria-pressed': o\.output === A\.selected \? 'true' : 'false'/);
  assert.match(js, /node\.setAttribute\('aria-pressed', on \? 'true' : 'false'\)/);
  assert.doesNotMatch(css, /mobile-collapsed|inspector-closed|\.signal-tune|live-icon-(tune|collapse)/);
  assert.match(css, /\.signal-node-wrap > \.signal-node \{[^}]*padding-bottom: 46px/);
  assert.match(css, /\.signal-node-wrap > \.signal-live-actions \.signal-live-btn \{[^}]*font-size: \.54rem/);
  assert.match(css, /@container \(max-width: 860px\)/);
  assert.doesNotMatch(css, /\.signal-action(?!s)/);
});

test('workbench: overview power is shown by a label only and follows the actual effect', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  // The inspector owns the live meter only. Mute and Test stay once, on the
  // input and output cards in the scheme.
  assert.doesNotMatch(js, /inspector-live-mute|inspector-live-test|inspector-live-hint/);
  assert.doesNotMatch(css, /\.setting-card\.is-toggle|\.setting-card-state::before|\.setting-card-state\.is-on\s*\{[^}]*background/);
  assert.match(css, /\.setting-card-state\.is-on\s*\{\s*color:\s*var\(--channel,\s*var\(--accent-bright\)\)/);
  assert.match(js, /if \(section === 'eq'\) active = \(Array\.isArray\(o\.eq\)[\s\S]*?some\(\(band\) => band && band\.enabled\)/);
  assert.match(js, /if \(section === 'compressor'\) active = Boolean\(o\.compressor && o\.compressor\.enabled\)/);
  assert.match(js, /const gain = Number\(o\.gain_db\); active = Number\.isFinite\(gain\) && gain !== 0/);
  assert.match(js, /const delay = Number\(o\.delay_ms\); active = Number\.isFinite\(delay\) && delay > 0/);
  assert.match(js, /if \(section === 'polarity'\)[\s\S]*?label: T\(active \? 'polarityInverted' : 'polarityNormal'\)/);
  assert.match(js, /STR\.ru\.sectionStateOutputOff = 'Выход выключен'; STR\.en\.sectionStateOutputOff = 'Output off'/);
});

test('workbench: full range does not claim an active filter and a disabled output applies no section', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const kinds = js.match(/const RANGE_FILTER_KINDS = \[[^\]]+\];/)[0];
  const start = js.indexOf('  function sectionPowerState(section, o) {');
  const end = js.indexOf('  function sectionStateBadge(state) {', start);
  assert.ok(start > 0 && end > start);
  const A = { runtime: { connected: true, bypass_nodes: [] } };
  const sectionPowerState = new Function('T', 'A', `${kinds}\n${js.slice(start, end)}\nreturn sectionPowerState;`)((key) => key, A);
  const enabled = {
    enabled: true, inverted: false, gain_db: 0, delay_ms: 0,
    range: { kind: 'full' }, eq: [], compressor: { enabled: false },
  };
  assert.deepEqual(sectionPowerState('range', enabled), { active: false, label: 'rangeFull' });
  for (const kind of ['lowpass', 'highpass', 'bandpass']) {
    assert.deepEqual(sectionPowerState('range', { ...enabled, range: { kind } }), { active: true, label: 'sectionStateOn' });
  }
  for (const range of [{ kind: 'unknown' }, null, undefined]) {
    assert.deepEqual(sectionPowerState('range', { ...enabled, range }), { active: false, label: 'sectionStateOff' });
  }
  assert.deepEqual(sectionPowerState('eq', { ...enabled, eq: [{ enabled: false }] }), { active: false, label: 'sectionStateOff' });
  assert.deepEqual(sectionPowerState('eq', { ...enabled, eq: [{ enabled: false }, { enabled: true }] }), { active: true, label: 'sectionStateOn' });
  assert.deepEqual(sectionPowerState('compressor', { ...enabled, compressor: { enabled: true } }), { active: true, label: 'sectionStateOn' });
  assert.deepEqual(sectionPowerState('gain', { ...enabled, gain_db: -0.5 }), { active: true, label: 'sectionStateOn' });
  assert.deepEqual(sectionPowerState('gain', { ...enabled, gain_db: 0.5 }), { active: true, label: 'sectionStateOn' });
  assert.deepEqual(sectionPowerState('gain', { ...enabled, gain_db: Number.NaN }), { active: false, label: 'sectionStateOff' });
  assert.deepEqual(sectionPowerState('delay', { ...enabled, delay_ms: 0.1 }), { active: true, label: 'sectionStateOn' });
  assert.deepEqual(sectionPowerState('delay', { ...enabled, delay_ms: -1 }), { active: false, label: 'sectionStateOff' });
  assert.deepEqual(sectionPowerState('polarity', { ...enabled, inverted: true }), { active: true, label: 'polarityInverted' });
  assert.deepEqual(sectionPowerState('polarity', enabled), { active: false, label: 'polarityNormal' });
  const disabled = {
    ...enabled, enabled: false, inverted: true, gain_db: -6, delay_ms: 10,
    range: { kind: 'lowpass' }, eq: [{ enabled: true }], compressor: { enabled: true },
  };
  for (const section of ['range', 'eq', 'compressor', 'gain', 'delay', 'polarity']) {
    assert.deepEqual(sectionPowerState(section, disabled), { active: false, label: 'sectionStateOutputOff' });
  }
  A.runtime.bypass_nodes = [
    { name: 'dsp_out1_eq_0', output: 1, section: 'eq', bypassed: true },
    { name: 'dsp_out1_eq_1', output: 1, section: 'eq', bypassed: false },
    { name: 'dsp_out2_gain', output: 2, section: 'gain', bypassed: true },
  ];
  assert.deepEqual(sectionPowerState('eq', { ...enabled, output: 1 }), { active: false, bypass: true, label: 'bypassCard' });
  assert.deepEqual(sectionPowerState('gain', { ...enabled, output: 1 }), { active: false, label: 'sectionStateOff' });
  assert.deepEqual(sectionPowerState('gain', { ...enabled, output: 2, gain_db: -1 }), { active: false, bypass: true, label: 'bypassCard' });
});

test('workbench: the narrow inspector keeps a selected-channel indicator to return to the scheme', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /<button id="inspector-return" class="inspector-return" type="button" hidden>/);
  assert.match(js, /back\.className = `inspector-return channel-\$\{n\}`/);
  assert.match(js, /\$\('inspector-return-name'\)\.textContent = outputName\(o\)/);
  assert.match(js, /\$\('inspector-return'\)\.addEventListener\('click',[\s\S]*?node\.scrollIntoView/);
  assert.match(css, /\.inspector-return\s*\{\s*display:\s*none;/);
  assert.match(css, /\.inspector-return:not\(\[hidden\]\)\s*\{[\s\S]*?position:\s*sticky;[\s\S]*?min-height:\s*48px/);
  assert.match(css, /\.inspector\s*\{[^}]*scroll-margin-top:\s*142px/);
});

test('workbench: changing the range keeps only fields accepted by the scheme backend', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.js'), 'utf8');
  const rangeKinds = js.match(/const RANGE_KINDS = \[[^\]]+\];/)[0];
  const filterTypes = js.match(/const FILTER_TYPES = \[[^\]]+\];/)[0];
  const start = js.indexOf('  function filterOrderValid(family, order) {');
  const end = js.indexOf('  function computeErrors() {', start);
  assert.ok(start > 0 && end > start);
  const rangeAfterKind = new Function(`${rangeKinds}\n${filterTypes}\n${js.slice(start, end)}\nreturn rangeAfterKind;`)();
  const before = { kind: 'bandpass', low_hz: 80, low_type: 'butterworth', low_order: 3, high_hz: 2500, high_type: 'linkwitz_riley', high_order: 8 };
  assert.deepEqual(Object.keys(rangeAfterKind(before, 'full')).sort(), ['kind']);
  assert.deepEqual(rangeAfterKind(before, 'highpass'), { kind: 'highpass', low_hz: 80, low_type: 'butterworth', low_order: 3 });
  assert.deepEqual(rangeAfterKind(before, 'lowpass'), { kind: 'lowpass', high_hz: 2500, high_type: 'linkwitz_riley', high_order: 8 });
  assert.deepEqual(rangeAfterKind(before, 'bandpass'), before);
  const fresh = rangeAfterKind({ kind: 'full' }, 'bandpass');
  assert.equal(fresh.low_type, 'linkwitz_riley');
  assert.equal(fresh.low_order, 4);
  assert.ok(fresh.low_hz < fresh.high_hz);
  assert.deepEqual(rangeAfterKind({ kind: 'full', low_type: 'butterworth', low_order: 3 }, 'highpass'), { kind: 'highpass', low_hz: 20, low_type: 'butterworth', low_order: 3 });
  assert.deepEqual(rangeAfterKind({ kind: 'full', low_type: 'linkwitz_riley', low_order: 3 }, 'highpass'), { kind: 'highpass', low_hz: 20, low_type: 'linkwitz_riley', low_order: 4 });
  assert.equal(rangeAfterKind(before, 'all'), null);
});

test('workbench: calculated crossover curves use LR squaring and Butterworth order correctly', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.js'), 'utf8');
  const start = js.indexOf('  function powerDb(level)');
  const end = js.indexOf('  function bandResponseDb(band, f)', start);
  const filterResponseDb = new Function(`${js.slice(start, end)}\nreturn filterResponseDb;`)();
  const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.025, `${actual} != ${expected}`);
  for (const kind of ['lowpass', 'highpass']) {
    const edge = kind === 'lowpass' ? 'high' : 'low';
    const response = (hz, cutoff, family, order) => filterResponseDb({ kind, [`${edge}_hz`]: cutoff, [`${edge}_type`]: family, [`${edge}_order`]: order }, hz);
    close(response(100, 100, 'linkwitz_riley', 4), -6.0206);
    close(response(100, 100, 'butterworth', 4), -3.0103);
    if (kind === 'lowpass') { close(response(200, 100, 'linkwitz_riley', 4), -24.609); close(response(200, 100, 'butterworth', 4), -24.099); }
    else { close(response(50, 100, 'linkwitz_riley', 4), -24.609); close(response(50, 100, 'butterworth', 4), -24.099); }
  }
});

test('workbench: losing the final enabled output is guarded in the UI and in local validation', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.js'), 'utf8');
  assert.match(js, /const outputs = visibleOutputs\(\);\s*if \(!outputs\.some\(\(output\) => output\.enabled\)\) errs\.outputs = T\('v\.outputsRequired'\);/);
  assert.match(js, /if \(!enabled && o\.enabled && !visibleOutputs\(\)\.some\(\(other\) => other\.output !== o\.output && other\.enabled\)\)/);
  assert.match(js, /'v\.outputsRequired'\] = 'Оставьте включённым хотя бы один выход\.';/);
  assert.match(js, /type: 'number'[\s\S]*?data-field': `eq-\$\{n\}-\$\{index\}-type`|'data-field': `\$\{prefix\}-type`/);
  assert.match(js, /band\.type = event\.target\.value; renderGraph\(\); renderEqSettingsGraph\(\); refreshSectionCards\(\); refreshInvalidMarks\(\); renderCanvas\(\);/);
  assert.match(js, /const nowX = xFor\(delay\);[\s\S]*?S\('line', \{ x1: nowX, y1: 29, x2: nowX, y2: axisY, class: 'delay-now' \}\)/);
});

test('workbench: live bypass stages several switches and changes sound only from Apply', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  // The full switch list is no longer inline in the inspector or every filter dialog.
  assert.match(html, /<dialog id="bypass-dialog"[\s\S]*?data-bypass-rows="0"/);
  assert.match(html, /id="bypass-dialog-change"[^>]*role="status"/);
  assert.match(html, /id="bypass-dialog-cancel"[^>]*data-i18n="bypassCancel"/);
  assert.match(html, /id="bypass-dialog-apply"[^>]*data-i18n="bypassApply" disabled/);
  assert.match(html, /id="bypass-danger-notice"[^>]*role="alert"[^>]*hidden/);
  assert.match(html, /<dialog id="bypass-confirm-dialog" class="modal modal-small bypass-confirm-dialog"/);
  assert.match(html, /<input type="checkbox" id="bypass-confirm-ack">/);
  assert.match(html, /id="bypass-confirm-submit"[^>]*disabled/);
  assert.doesNotMatch(html, /data-bypass-restore/);
  assert.match(html, /data-close-dialog="bypass-dialog"/);
  assert.doesNotMatch(js, /bypassEditorPanel|inspector-live-bypass/);
  assert.doesNotMatch(css, /inspector-live-bypass|live-bypass-editor/);
  assert.equal((html.match(/data-bypass-rows="0"/g) || []).length, 1, 'only the bypass dialog owns the switch list');
  assert.doesNotMatch(js, /h\('div', \{ class: 'live-bypass-rows'/);
  // The small button sits in the output settings heading and opens the dialog.
  assert.match(js, /class: 'inspector-overview-heading'[\s\S]{0,450}id: 'live-bypass-open'[\s\S]{0,350}onclick: openBypassDialog/);
  assert.match(js, /function openBypassDialog\(\)[\s\S]{0,950}dialog\.showModal\(\);/);
  // A checkbox only stages its desired state. No confirmation, request or dialog close belongs there.
  const stageStart = js.indexOf('  function stageRuntimeBypass(name, bypass, n) {');
  assert.ok(stageStart > 0);
  const stageEnd = js.indexOf('  async function commitRuntimeBypass(n) {', stageStart);
  assert.ok(stageEnd > stageStart);
  const stageSource = js.slice(stageStart, stageEnd);
  assert.match(stageSource, /pending\.add\(name\); else pending\.delete\(name\);/);
  assert.match(stageSource, /refreshBypassUI\(\);/);
  assert.doesNotMatch(stageSource, /api\(|toast|closeBypassDialog|askConfirm/);
  // Only Apply commits the difference; failed requests leave the staged selection open for retry.
  assert.match(js, /function bypassNeedsConfirmation\(changes\)[\s\S]{0,180}change\.bypass === true && change\.node && change\.node\.section === 'range'/);
  assert.match(js, /async function applyRuntimeBypassChanges\(changes, n, acknowledged\)[\s\S]{0,1800}if \(acknowledged === true && change\.bypass === true && change\.node\.section === 'range'\) payload\.crossover_acknowledged = true;[\s\S]{0,160}api\('\/api\/runtime\/bypass', payload\)/);
  assert.match(js, /async function commitRuntimeBypass\(n\)[\s\S]{0,450}const changes = bypassChanges\(n\);[\s\S]{0,180}if \(bypassNeedsConfirmation\(changes\)\) \{ openBypassConfirmation\(n, changes\); return; \}[\s\S]{0,220}applyRuntimeBypassChanges\(changes, n, false\);[\s\S]{0,110}if \(applied\) \{[\s\S]{0,90}closeBypassDialog\(\);/);
  assert.match(js, /async function confirmRuntimeBypass\(n\)[\s\S]{0,1100}if \(!dialog \|\| !ack \|\| !ack\.checked \|\| bypassRuntimeBlocked\(\) \|\| !bypassSelection\(n\)\) return;[\s\S]{0,700}applyRuntimeBypassChanges\(changes, n, true\);/);
  assert.match(js, /function refreshBypassConfirmationUI\(\)[\s\S]{0,560}submit\.disabled = busy \|\| bypassRuntimeBlocked\(\) \|\| !ack\.checked;/);
  assert.match(js, /const dangerNotice = \$\('bypass-danger-notice'\);[\s\S]{0,110}dangerNotice\.hidden = !\(dialog && dialog\.open && bypassNeedsConfirmation\(bypassChanges/);
  assert.match(js, /\$\('bypass-confirm-ack'\)\.addEventListener\('change', refreshBypassConfirmationUI\);/);
  assert.match(js, /\$\('bypass-confirm-submit'\)\.addEventListener\('click',[\s\S]{0,130}confirmRuntimeBypass\(Number\(bypassConfirmDialog\.getAttribute\('data-output'\)\)\);/);
  assert.match(js, /\$\('bypass-confirm-cancel'\)\.addEventListener\('click', closeBypassConfirmation\);/);
  assert.match(js, /\$\('bypass-dialog-apply'\)\.addEventListener\('click',[\s\S]{0,160}commitRuntimeBypass\(Number\(bypassDialog\.getAttribute\('data-output'\)\)\);/);
  assert.match(js, /\$\('bypass-dialog-cancel'\)\.addEventListener\('click', closeBypassDialog\);/);
  assert.match(js, /bypassDialog\.addEventListener\('close', \(\) => \{[\s\S]{0,130}A\.bypassPending = null; A\.bypassOutput = null;[\s\S]{0,80}refreshBypassUI\(\);/);
  // Filter dialogs show a warning instead of a second copy of all live switches.
  assert.match(js, /function renderSettingsDialog\(\)[\s\S]{0,950}body\.appendChild\(bypassWarning\);/);
  assert.match(js, /function sectionBypassWarning\(section, n\)[\s\S]{0,500}data-section-bypass-warning/);
  assert.match(js, /data-section-bypass-warning/);

  const start = js.indexOf('  function bypassSelection(n) {');
  const end = js.indexOf('  function refreshBypassRows(container) {', start);
  assert.ok(start > 0 && end > start);
  const nodes = [
    { name: 'dsp_out1_range', output: 1, section: 'range', bypassed: false },
    { name: 'dsp_out1_eq_0', output: 1, section: 'eq', bypassed: false },
    { name: 'dsp_out1_eq_1', output: 1, section: 'eq', bypassed: false },
    { name: 'dsp_out1_gain', output: 1, section: 'gain', bypassed: true },
  ];
  let refreshes = 0;
  const A = { bypassOutput: 1, bypassPending: new Set(['dsp_out1_gain']) };
  const { bypassChanges, stageRuntimeBypass } = new Function('A', 'runtimeBypassNodes', 'bypassRuntimeBlocked', 'refreshBypassUI', 'T', [
    js.slice(start, end),
    'return { bypassChanges, stageRuntimeBypass };',
  ].join('\n'))(A, () => nodes, () => false, () => { refreshes++; }, (key) => key);
  assert.deepEqual(bypassChanges(1), [], 'opening the dialog does not stage already-applied state');
  stageRuntimeBypass('dsp_out1_range', true, 1);
  stageRuntimeBypass('dsp_out1_eq_1', true, 1);
  assert.deepEqual([...A.bypassPending], ['dsp_out1_gain', 'dsp_out1_range', 'dsp_out1_eq_1'], 'several independent stages accumulate without applying');
  assert.equal(refreshes, 2);
  assert.deepEqual(bypassChanges(1), [
    { name: 'dsp_out1_range', bypass: true, node: nodes[0] },
    { name: 'dsp_out1_eq_1', bypass: true, node: nodes[2] },
  ], 'Apply would contain only the two changed stages, not the already bypassed gain');
  stageRuntimeBypass('dsp_out1_eq_1', false, 1);
  assert.deepEqual(bypassChanges(1).map((item) => item.name), ['dsp_out1_range'], 'changing a staged checkbox back removes it from the batch');
  stageRuntimeBypass('dsp_out1_gain', false, 1);
  stageRuntimeBypass('dsp_out1_range', false, 1);
  assert.deepEqual(bypassChanges(1).map((item) => ({ name: item.name, bypass: item.bypass })), [{ name: 'dsp_out1_gain', bypass: false }], 'returning a bypassed stage to processing is one staged change');
  stageRuntimeBypass('dsp_out1_gain', true, 1);
  assert.deepEqual(bypassChanges(1), [], 'returning all switches to their live state clears Apply');
  assert.equal(bypassChanges(2).length, 0, 'another output has no staged batch');
});

test('workbench: bypass glow and warnings are bright blinking red, never channel amber', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.css'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench', 'workbench.js'), 'utf8');
  assert.match(css, /\.live-bypass-open\.is-bypassed \{[^}]*border-color: var\(--alarm\)[^}]*animation: bypass-button-blink/);
  assert.match(css, /@keyframes bypass-button-blink \{[\s\S]*?0 0 19px rgba\(255, 62, 82, \.72\)/);
  assert.match(css, /\.live-bypass-row input:checked \+ \.switch-track \{ background: var\(--alarm\);/);
  assert.match(css, /\.live-bypass-row\.is-on \.live-bypass-name \{[^}]*var\(--alarm-bright\)[^}]*animation: bypass-text-blink/);
  assert.match(css, /\.live-bypass-row\.is-on \.live-bypass-state \{ color: var\(--alarm-bright\);/);
  assert.match(css, /\.bypass-warning \{[^}]*var\(--alarm-line\)[^}]*animation: bypass-border-blink/);
  assert.match(css, /\.bypass-warning > span:last-child \{ animation: bypass-text-blink/);
  assert.match(css, /\.bypass-danger-notice \{[^}]*var\(--alarm-line\)[^}]*animation: bypass-border-blink/);
  assert.match(css, /\.bypass-confirm-dialog \{[^}]*border: 2px solid var\(--alarm\)/);
  assert.match(css, /\.bypass-confirm-head \{[^}]*background: var\(--alarm-soft\)/);
  assert.match(css, /\.bypass-confirm-submit \{[^}]*background: var\(--alarm\)/);
  assert.match(css, /\.bypass-confirm-submit:disabled \{[^}]*cursor: not-allowed/);
  assert.match(css, /\.setting-card\.is-bypassed \.setting-card-state \{[^}]*var\(--alarm-bright\)[^}]*animation: bypass-text-blink/);
  assert.match(css, /\.signal-chip\.bypass \{[^}]*var\(--alarm-bright\)[^}]*animation: bypass-text-blink/);
  assert.match(js, /for \(const chip of document\.querySelectorAll\('\[data-bypass-chip\]'\)\)/, 'live bypass warnings update output cards in the signal map, not only descendants of the inspector');
  assert.doesNotMatch(js, /inspector\.querySelectorAll\('\[data-bypass-chip\]'\)/);
  assert.match(css, /\.live-bypass-row\.is-staged \.live-bypass-state \{ color: var\(--accent-bright\); \}/);
  assert.match(css, /\.live-bypass-row\.is-on\.is-staged \.live-bypass-state \{ color: var\(--alarm-bright\); \}/);
  assert.doesNotMatch(js, /bypass-dialog.*data-bypass-restore|restoreAllBypass/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?animation: none !important/);
  const bypassRules = css.split('\n').filter((line) => /live-bypass|bypass-warning|bypass-dialog-status|bypass-danger-notice|bypass-confirm|setting-card\.is-bypassed|signal-chip\.bypass/.test(line));
  assert.ok(bypassRules.length > 15);
  assert.ok(bypassRules.every((line) => !/var\(--amber/.test(line)), 'bypass styling must not reuse channel amber');
});

test('workbench: an automatic stereo profile limits drafts and starting points to two channels', async () => {
  const fake = backend();
  const original = fake.plugin._runBridge;
  fake.plugin.config.card_profile = 'usb-card-two';
  fake.plugin._runBridge = async (args, opts) => {
    if (args[0] === 'catalog') return {
      profiles: [
        { id: 'u7-prime-super', available: true, card_id: 'U7', channels: 8, device: 0 },
        { id: 'usb-card-two', available: true, card_id: 'USB', channels: 2, device: 0, automatic: true },
      ],
      templates: [
        { id: 'stereo_2_0', available: true, channels_needed: 2 },
        { id: 'four_way_4_0', available: true, channels_needed: 6 },
      ],
      active: { exists: false }, service: {},
    };
    const result = await original(args, opts);
    if (args[0] === 'scheme-draft') {
      const channels = Number(args[args.indexOf('--channels') + 1]);
      result.scheme.outputs = result.scheme.outputs.slice(0, channels);
    }
    return result;
  };
  const server = new WorkbenchServer(fake.plugin, {
    host: '127.0.0.1', port: 0, root: '/trusted', stateRoot: '/state', dataRoot: '/data', historyRoot: '/history',
  });
  const wide = clone(fake.first);
  wide.id = 'sch_wide6';
  wide.revision.scheme.name = 'Широкая';
  wide.revision.scheme.outputs.forEach((item) => { if (item.output <= 6) { item.enabled = true; item.source = 'L'; } });
  fake.schemes.set(wide.id, { view: wide, history: [] });
  const state = await server.state();
  assert.deepEqual(state.catalog.data.selected, { profile_id: 'usb-card-two', channels: 2 });
  assert.deepEqual(state.schemes.schemes.map((item) => [item.id, item.required_channels]), [['sch_existing1', 2], ['sch_wide6', 6]]);
  assert.equal((await server.open('sch_existing1')).view.id, 'sch_existing1');
  await assert.rejects(() => server.open('sch_wide6'), (error) => error.code === 'SCHEME_CHANNELS_UNSUPPORTED');
  await assert.rejects(() => server.create({ base_id: 'four_way_4_0' }), (error) => error.code === 'TEMPLATE_CHANNELS_UNSUPPORTED');
  const created = await server.create({ base_id: 'stereo_2_0' });
  assert.equal(created.view.revision.scheme.outputs.length, 2);
  const draftCall = fake.calls.find((call) => call.args[0] === 'scheme-draft');
  assert.equal(draftCall.args[draftCall.args.indexOf('--channels') + 1], '2');
  const tooWide = clone(fake.first.revision.scheme);
  tooWide.outputs[2].enabled = true;
  tooWide.outputs[2].source = 'L';
  await assert.rejects(() => server.save({ id: 'sch_existing1', expected_revision: 1, scheme: tooWide }),
    (error) => error.code === 'SCHEME_CHANNELS_UNSUPPORTED');
  assert.equal(fake.schemes.get('sch_existing1').view.revision.revision, 1, 'a rejected wide draft must not reach the store');
  assert.equal(fake.calls.some((call) => call.args[0] === 'scheme-update'), false);
});

test('workbench: the signal map uses only as many output columns as the card has pairs', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio', 'workbench');
  const css = fs.readFileSync(path.join(root, 'workbench.css'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'workbench.js'), 'utf8');
  // Four-channel cards have two output columns, not four mostly empty ones.
  // Their wider two-column cards keep the input actions on one row so the map
  // stays shorter than the old five-column desktop layout.
  assert.match(css, /grid-template-columns:\s*var\(--signal-input-column\)\s+repeat\(var\(--signal-output-columns,\s*4\),\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.signal-map\.roomy\s*\{[^}]*max-width:\s*860px/);
  assert.match(css, /\.signal-map\.roomy \.signal-input-actions\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /\.signal-map\.roomy \.signal-chip\.range\s*\{[^}]*flex:\s*0\s+1\s+auto/);
  assert.match(css, /\.signal-map\.roomy\.single-output\s*\{[^}]*max-width:\s*620px/);
  assert.match(css, /\.signal-map\.three-output-columns\s*\{[^}]*min-width:\s*520px/);
  assert.match(js, /Math\.ceil\(CHANNEL_COUNT\s*\/\s*2\)/);
  assert.match(js, /map\.style\.setProperty\('--signal-output-columns',\s*String\(columns\)\)/);
  assert.match(js, /map\.classList\.toggle\('roomy',\s*columns\s*<=\s*2\)/);
  assert.match(js, /map\.classList\.toggle\('single-output',\s*columns\s*===\s*1\)/);
  assert.match(js, /map\.classList\.toggle\('three-output-columns',\s*columns\s*===\s*3\)/);
});

test('workbench: standard stereo starter presets cover full-range, subwoofer, two-way and three-way cards', () => {
  const root = path.join(__dirname, '..', 'plugins', 'dspstudio');
  const backendRoot = path.join(root, 'backend');
  const expected = {
    stereo_2_0: { outputs: 2, types: null },
    stereo_2_1: { outputs: 3, types: [['linkwitz_riley_highpass'], ['linkwitz_riley_highpass'], ['linkwitz_riley_highpass', 'linkwitz_riley_lowpass']] },
    stereo_2way_4: { outputs: 4, types: [['linkwitz_riley_lowpass'], ['linkwitz_riley_lowpass'], ['linkwitz_riley_highpass'], ['linkwitz_riley_highpass']] },
    stereo_3way_6: { outputs: 6, types: [['linkwitz_riley_highpass', 'linkwitz_riley_lowpass'], ['linkwitz_riley_highpass', 'linkwitz_riley_lowpass'], ['linkwitz_riley_highpass'], ['linkwitz_riley_highpass'], ['linkwitz_riley_lowpass'], ['linkwitz_riley_lowpass']] },
  };
  for (const id of ['stereo_2_0', 'stereo_2_1', 'stereo_2way_4', 'stereo_3way_6']) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'templates', `${id}.json`), 'utf8'));
    assert.equal(manifest.id, id);
    assert.ok(fs.existsSync(path.join(backendRoot, manifest.matrix)), `${id} matrix exists`);
    if (!expected[id].types) continue;
    assert.ok(fs.existsSync(path.join(backendRoot, manifest.dsp_profile)), `${id} DSP profile exists`);
    const dsp = JSON.parse(fs.readFileSync(path.join(backendRoot, manifest.dsp_profile), 'utf8'));
    assert.equal(dsp.outputs.length, 8, `${id} keeps neutral slots up to the widest card`);
    assert.deepEqual(dsp.outputs.slice(0, expected[id].outputs).map((output) => output.filters.slice(0, 2).filter((filter) => /linkwitz_riley/.test(filter.type)).map((filter) => filter.type)), expected[id].types);
    for (const output of dsp.outputs.slice(0, expected[id].outputs)) {
      assert.equal(output.gain_db, -6);
      assert.equal(output.delay_ms, 0);
      assert.equal(output.inverted, false);
      assert.equal(output.limiter.clip_db, -1);
      assert.ok(output.filters.filter((filter) => /linkwitz_riley/.test(filter.type)).every((filter) => filter.order === 4));
    }
    assert.match(dsp.description, /not (?:an acoustically )?measured|not a measured|unmeasured/i);
  }
  const js = fs.readFileSync(path.join(root, 'workbench', 'workbench.js'), 'utf8');
  assert.match(js, /const order = \['stereo_2_0', 'stereo_2_1', 'stereo_2way_4', 'stereo_3way_6'/);
  assert.match(js, /'base\.stereo_2_1\.name': 'Стерео 2\.1/);
  assert.match(js, /'base\.stereo_2way_4\.name': '2-way stereo/);
  assert.match(js, /'base\.stereo_3way_6\.name': '3-way stereo/);
});
