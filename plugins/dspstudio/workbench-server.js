'use strict';

// The Workbench is an optional LAN page for the same personal-scheme backend
// used by Volumio's native settings UI.  It owns no audio code and cannot write
// YAML.  The only switch path is scheme-apply, with a fresh root-side preview
// and a per-page, one-use confirmation token consumed before the call.

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { WorkbenchRuntime } = require('./workbench-runtime.js');
const { AudioControl } = require('./audio-control.js');
const { VolumioPlayback } = require('./playback-control.js');

const NAME = 'dspstudio_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const BODY_LIMIT = 280 * 1024;
const PAIR_FAILURE_LIMIT = 5;
const PAIR_FAILURE_WINDOW_MS = 5 * 60 * 1000;
const SCHEME_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

function localError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function hash(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function number(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// A project may still contain the eight logical rows used by the renderer.
// Only rows that are actually enabled require physical outputs on the card.
function requiredChannels(scheme) {
  const outputs = scheme && Array.isArray(scheme.outputs) ? scheme.outputs : [];
  return Math.max(1, ...outputs.filter(function (item) { return item && item.enabled; })
    .map(function (item) { return Number(item.output) || 1; }));
}

function listRequiredChannels(scheme) {
  if (scheme && Number.isInteger(Number(scheme.required_channels)) && Number(scheme.required_channels) >= 1) {
    return Number(scheme.required_channels);
  }
  const enabled = scheme && Array.isArray(scheme.enabled_outputs) ? scheme.enabled_outputs : [];
  if (enabled.length) return Math.max(1, ...enabled.map(function (item) { return Number(item) || 1; }));
  return requiredChannels(scheme);
}

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try { result[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch (_) { /* ignore malformed cookie */ }
  }
  return result;
}

class WorkbenchServer {
  constructor(plugin, options) {
    const settings = options || {};
    this.plugin = plugin;
    this.root = settings.root || process.env.DSPSTUDIO_ROOT || '/opt/dspstudio-volumio';
    this.stateRoot = settings.stateRoot || process.env.DSPSTUDIO_STATE_ROOT || '/home/volumio/dsp-studio';
    this.dataRoot = settings.dataRoot || process.env.DSPSTUDIO_DATA_ROOT || '/home/volumio/dsp-studio-data';
    this.historyRoot = settings.historyRoot || process.env.DSPSTUDIO_HISTORY_ROOT || '/var/lib/dspstudio-volumio/history';
    this.host = settings.host || process.env.DSPSTUDIO_WORKBENCH_HOST || '0.0.0.0';
    this.port = number(settings.port === undefined ? process.env.DSPSTUDIO_WORKBENCH_PORT : settings.port, 3099);
    this.publicUrl = settings.publicUrl || process.env.DSPSTUDIO_WORKBENCH_URL || '';
    this.staticDir = settings.staticDir || path.join(__dirname, 'workbench');
    this.sessionTtlMs = settings.sessionTtlMs || SESSION_TTL_MS;
    this.previewTtlMs = settings.previewTtlMs || PREVIEW_TTL_MS;
    this.pairFailureWindowMs = settings.pairFailureWindowMs || PAIR_FAILURE_WINDOW_MS;
    this._server = null;
    this._sessions = new Map();
    this._plans = new Map();
    this._failures = [];
    this._busy = false;
    this.audioControl = settings.audioControl || (plugin && plugin._audioControl) || new AudioControl();
    this.playback = settings.playback || new VolumioPlayback();
    this.restartReconnectMs = settings.restartReconnectMs === undefined ? 5000 : Math.max(0, Number(settings.restartReconnectMs) || 0);
    // Node's test runner must stay offline by default.  A test (or a custom
    // installation) can opt in with runtime:true or a runtime options object.
    this._runtimeSetting = settings.runtime === undefined
      ? (process.env.NODE_TEST_CONTEXT ? false : true) : settings.runtime;
    this.runtime = null;
  }

  log(level, message) {
    try {
      if (this.plugin && typeof this.plugin._log === 'function') this.plugin._log(level, `workbench: ${message}`);
    } catch (_) { /* logging must never affect audio or auth */ }
  }

  async bridge(command, extra, input, settings) {
    // The bridge exposes separate argument sets. Catalog and live apply read
    // the trusted state root; personal scheme operations read user data, and
    // only preview needs both roots. Passing every root to every command made
    // the real argparse reject the catalog request (the browser then showed
    // "starting points unavailable") even though the fake backend accepted it.
    const trustedOnly = command === 'catalog' || command === 'scheme-apply';
    const rootArgs = trustedOnly
      ? ['--root', this.root, '--state-root', this.stateRoot]
      : ['--root', this.root, '--data-root', this.dataRoot];
    const args = [command].concat(rootArgs, extra || []);
    const options = Object.assign({}, settings || {}, input === undefined ? {} : { input: clone(input) });
    return this.plugin._runBridge(args, options);
  }

  errorInfo(error) {
    const code = error && error.code ? String(error.code) : 'UNKNOWN';
    let message;
    try { message = this.plugin._errorText(error); } catch (_) { message = String((error && error.message) || code); }
    return { code, message: String(message || code) };
  }

  // ------------------------------- sign-in ---------------------------------

  // The PIN belongs to the Volumio plugin settings, not to this listener.
  // Read it on every attempt so replacing it in settings takes effect at once.
  pin() {
    try {
      if (this.plugin && typeof this.plugin._workbenchPin === 'function') return this.plugin._workbenchPin();
      const value = this.plugin && this.plugin.config && this.plugin.config.workbench_pin;
      return /^\d{4}$/.test(String(value || '')) ? String(value) : '0000';
    } catch (_) { return '0000'; }
  }

  pinReady() {
    try {
      if (this.plugin && typeof this.plugin._workbenchPinReady === 'function') {
        return this.plugin._workbenchPinReady() === true;
      }
      return this.plugin && this.plugin.config && this.plugin.config.pin_initialized === true;
    } catch (_) { return false; }
  }

  _recentFailures(now) {
    const windowMs = this.pairFailureWindowMs;
    this._failures = this._failures.filter(function (time) { return now - time < windowMs; });
    return this._failures;
  }

  _rotateSessions(now) {
    for (const [key, session] of this._sessions) if (now >= session.expiresAt) this._sessions.delete(key);
  }

  _newSession() {
    const now = Date.now();
    this._rotateSessions(now);
    while (this._sessions.size >= 32) this._sessions.delete(this._sessions.keys().next().value);
    const token = crypto.randomBytes(32).toString('base64url');
    const session = {
      key: hash(token), csrf: crypto.randomBytes(24).toString('base64url'), expiresAt: now + this.sessionTtlMs,
    };
    this._sessions.set(session.key, session);
    return { token, session };
  }

  invalidateSessions() {
    this._sessions.clear();
    this._plans.clear();
  }

  _session(req) {
    const token = parseCookies(req.headers.cookie)[NAME];
    if (!token) return null;
    const key = hash(token);
    const session = this._sessions.get(key);
    if (!session) return null;
    if (Date.now() >= session.expiresAt) { this._sessions.delete(key); return null; }
    return { key, session };
  }

  pair(code) {
    const now = Date.now();
    if (!this.pinReady()) {
      throw localError('PIN_SETUP_REQUIRED', 'set a new password in the Volumio plugin settings first');
    }
    if (this._recentFailures(now).length >= PAIR_FAILURE_LIMIT) {
      throw localError('PAIR_RATE_LIMITED', 'too many pairing attempts');
    }
    const presented = Buffer.from(String(code || '').replace(/\s+/g, ''));
    const expected = Buffer.from(this.pin());
    const matches = presented.length === expected.length && crypto.timingSafeEqual(presented, expected);
    if (!matches) {
      this._failures.push(now);
      throw localError('INVALID_PAIR_CODE', 'the workbench password is not valid');
    }
    this._failures = [];
    return this._newSession();
  }

  revoke(sessionKey) {
    this._sessions.delete(sessionKey);
    for (const [token, plan] of this._plans) if (plan.session === sessionKey) this._plans.delete(token);
  }

  // ------------------------------- state -----------------------------------

  async _catalog() {
    return this.bridge('catalog');
  }

  _activeName(catalog) {
    const active = (catalog && catalog.active) || {};
    const matrix = String(active.matrix || '').replace(/\.json$/i, '');
    const found = (catalog.templates || []).find(function (item) {
      return item && String(item.matrix || '').replace(/\.json$/i, '') === matrix && matrix !== '';
    });
    if (!active.exists) return '';
    if (!found) return '';
    try { return this.plugin._templateTitle(found.id); } catch (_) { return found.title || found.id; }
  }

  _safeCatalog(catalog) {
    const templates = (catalog.templates || []).map(function (item) {
      return {
        id: item.id, available: item.available !== false, title: item.title || '', matrix: item.matrix || '',
        channels_needed: Number(item.channels_needed || 2),
        outputs: Array.isArray(item.outputs) ? item.outputs.map(function (out) {
          return { number: out.number, label: out.label || '' };
        }) : [],
      };
    });
    const profiles = (catalog.profiles || []).map(function (item) {
      return { id: item.id, available: item.available === true, channels: item.channels, card_id: item.card_id || '' };
    });
    const active = catalog.active || {};
    const service = catalog.service || {};
    const selected = catalog.selected || null;
    return {
      templates, profiles, active: {
        exists: active.exists === true, matrix: active.matrix || '', dsp_profile: active.dsp_profile || '',
      }, service: { active_state: service.active_state || '', error: Boolean(service.error) },
      selected, activeName: this._activeName(catalog),
    };
  }

  async _result(run, transform) {
    try {
      const value = await run();
      return { ok: true, data: transform ? transform(value) : value };
    } catch (error) {
      return { ok: false, error: this.errorInfo(error) };
    }
  }

  _requireCardChannels(scheme, profile) {
    const needed = requiredChannels(scheme);
    const available = Number(profile && profile.channels);
    if (!Number.isInteger(available) || available < 1) {
      throw localError('CARD_CHANNELS_UNKNOWN', 'the selected playback card did not report a valid output channel count');
    }
    if (needed > available) {
      throw localError('SCHEME_CHANNELS_UNSUPPORTED',
        `This scheme needs output ${needed}, but the selected playback card has only ${available} channels. Choose a smaller template or disable outputs above channel ${available}.`);
    }
    return available;
  }

  async state() {
    const settled = await Promise.all([
      this._result(() => this._catalog(), (value) => {
        const catalog = this._safeCatalog(value);
        try {
          const profile = this._chooseProfile(value);
          catalog.selected = { profile_id: profile.id, channels: Number(profile.channels || 0) };
        } catch (_) { catalog.selected = null; }
        return catalog;
      }),
      this._result(() => this.bridge('schemes')),
      this._result(() => this.bridge('scheme-history', ['--history-root', this.historyRoot])),
    ]);
    const schemes = settled[1].ok ? (settled[1].data.schemes || []).map(function (item) {
      return { ...item, required_channels: listRequiredChannels(item) };
    }) : [];
    const attempts = settled[2].ok ? (settled[2].data.attempts || []) : [];
    return {
      language: this.plugin._lang(),
      output_quality: typeof this.plugin._outputQuality === 'function'
        ? this.plugin._outputQuality()
        : { output_rate: 'auto', output_format: 'auto', resampler_profile: 'Balanced' },
      catalog: settled[0],
      schemes: { ok: settled[1].ok, schemes, error: settled[1].error || null },
      history: {
        ok: settled[2].ok, attempts: attempts.slice(0, 40),
        total: number(settled[2].data && settled[2].data.total, attempts.length), error: settled[2].error || null,
      },
    };
  }

  async _view(id) {
    if (!SCHEME_ID.test(String(id || ''))) throw localError('INVALID_REQUEST', 'invalid scheme id');
    const view = await this.bridge('scheme-get', ['--scheme-id', id]);
    if (!view || view.id !== id || !view.revision || !Number.isInteger(view.revision.revision) || !view.revision.scheme) {
      throw localError('BACKEND_IO_ERROR', 'the schemes backend returned an incomplete scheme');
    }
    return view;
  }

  async open(id) {
    const view = await this._view(id);
    const profile = this._chooseProfile(await this._catalog());
    this._requireCardChannels(view.revision.scheme, profile);
    return { view };
  }

  async restartAudio() {
    if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
    this._busy = true;
    let playbackPaused = false;
    let playbackResumed = false;
    try {
      const runtime = this.runtime;
      // A tone must never be left armed in a player which is about to restart.
      if (runtime) await runtime.stopTest('restart');
      // ALSA cannot be reopened underneath an actively playing MPD stream:
      // CamillaDSP exits with EBADPIPE on some USB cards. Pause first and
      // resume only after the new engine is connected again.
      let wasPlaying = false;
      try {
        wasPlaying = (await this.playback.getState()).playing === true;
      } catch (error) {
        this.log('warn', `playback state unavailable before restart: ${error.message || error}`);
      }
      if (wasPlaying) {
        await this.playback.toggle();
        let paused = await this.playback.getState();
        const pauseDeadline = Date.now() + 2500;
        while (paused.playing && Date.now() < pauseDeadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          paused = await this.playback.getState();
        }
        if (paused.playing) {
          throw localError('AUDIO_RESTART_PLAYER_BUSY', 'the player did not pause; CamillaDSP was not restarted');
        }
        playbackPaused = true;
      }
      await this.audioControl.restartAudio();
      let runtimeConnected = runtime ? runtime.snapshot().connected === true : false;
      const deadline = Date.now() + this.restartReconnectMs;
      while (runtime && !runtimeConnected && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        runtimeConnected = runtime.snapshot().connected === true;
      }
      if (playbackPaused && runtimeConnected) {
        try {
          // The paired player is still paused; this toggle resumes the same
          // queue only after CamillaDSP has a live connection.
          await this.playback.toggle();
          let resumed = await this.playback.getState();
          const resumeDeadline = Date.now() + 1000;
          while (!resumed.playing && Date.now() < resumeDeadline) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            resumed = await this.playback.getState();
          }
          playbackResumed = resumed.playing === true;
        } catch (error) {
          this.log('warn', `playback did not resume after restart: ${error.message || error}`);
        }
      }
      return { restarted: true, runtime_connected: runtimeConnected, playback_paused: playbackPaused, playback_resumed: playbackResumed };
    } catch (error) {
      if (!error || !error.code) throw localError('AUDIO_RESTART_FAILED', (error && error.message) || 'audio restart failed');
      throw error;
    } finally {
      this._busy = false;
    }
  }

  async create(payload) {
    const base = String((payload && payload.base_id) || '');
    if (!/^[a-z0-9_]{1,64}$/.test(base)) throw localError('INVALID_REQUEST', 'invalid starting scheme');
    const catalog = await this._catalog();
    const profile = this._chooseProfile(catalog);
    const template = (catalog.templates || []).find(function (item) { return item.id === base && item.available !== false; });
    if (!template) throw localError('INVALID_REQUEST', 'unavailable starting scheme');
    const available = Number(profile.channels);
    if (!Number.isInteger(available) || available < 1) {
      throw localError('CARD_CHANNELS_UNKNOWN', 'the selected playback card did not report a valid output channel count');
    }
    if (Number(template.channels_needed || 2) > available) {
      throw localError('TEMPLATE_CHANNELS_UNSUPPORTED',
        `This starting point needs ${template.channels_needed} outputs, but the selected playback device has only ${profile.channels} channels. Choose a smaller template for this card.`);
    }
    const draft = await this.bridge('scheme-draft', ['--template', base, '--channels', String(available)]);
    if (!draft || !draft.scheme) throw localError('BACKEND_IO_ERROR', 'the schemes backend returned no draft');
    const scheme = clone(draft.scheme);
    scheme.name = this.plugin._t('my.defaultName');
    scheme.note = draft.omitted_filters && draft.omitted_filters.length ? this.plugin._t('my.omittedNote') : '';
    const saved = await this.bridge('scheme-create', [], scheme);
    if (!saved || !saved.id || !saved.revision) throw localError('BACKEND_IO_ERROR', 'the schemes backend returned no saved scheme');
    return { view: saved, omitted_filters: Array.isArray(draft.omitted_filters) ? draft.omitted_filters : [] };
  }

  async save(payload) {
    const id = String((payload && payload.id) || '');
    const expected = Number(payload && payload.expected_revision);
    if (!SCHEME_ID.test(id) || !Number.isInteger(expected) || expected < 1) throw localError('INVALID_REQUEST', 'invalid save request');
    if (!payload || !payload.scheme || typeof payload.scheme !== 'object' || Array.isArray(payload.scheme)) throw localError('INVALID_REQUEST', 'missing scheme');
    const current = await this._view(id);
    if (current.revision.revision !== expected) {
      throw localError('SCHEME_REVISION_CONFLICT', 'the scheme was saved in another window');
    }
    const candidate = clone(payload.scheme);
    // Provenance is not editable: start point and the canonical storage schema
    // come from the stored revision, never from a browser draft.
    candidate.schema = current.revision.scheme.schema;
    candidate.base = clone(current.revision.scheme.base);
    // Saving must not throw away or add physical outputs behind the selected
    // card's back. The same limit is enforced again by scheme-preview/apply.
    this._requireCardChannels(candidate, this._chooseProfile(await this._catalog()));
    const saved = await this.bridge('scheme-update', ['--scheme-id', id, '--expected-revision', String(expected)], candidate);
    this._dropPlans(function (plan) { return plan.schemeId === id; });
    return { view: saved };
  }

  async deleteScheme(payload) {
    if (!payload || payload.confirmed !== true) throw localError('CONFIRMATION_REQUIRED', 'deleting a scheme needs explicit confirmation');
    if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
    const id = String((payload && payload.id) || '');
    const expected = Number(payload && payload.expected_revision);
    if (!SCHEME_ID.test(id) || !Number.isInteger(expected) || expected < 1) throw localError('INVALID_REQUEST', 'invalid delete request');
    const current = await this._view(id);
    if (current.current_revision !== expected) throw localError('SCHEME_REVISION_CONFLICT', 'the scheme was changed in another window');
    const deleted = await this.bridge('scheme-delete', ['--scheme-id', id, '--expected-revision', String(expected)]);
    if (!deleted || deleted.id !== id || deleted.revision !== expected) throw localError('BACKEND_IO_ERROR', 'the schemes backend did not confirm the deletion');
    this._dropPlans(function (plan) { return plan.schemeId === id; });
    return { deleted };
  }

  async exportScheme(payload) {
    const id = String((payload && payload.id) || '');
    if (!SCHEME_ID.test(id)) throw localError('INVALID_REQUEST', 'invalid scheme id');
    const exported = await this.bridge('scheme-export', ['--scheme-id', id]);
    if (!exported || exported.schema !== 'dspstudio.scheme_export.v1'
      || !exported.scheme || typeof exported.scheme !== 'object' || Array.isArray(exported.scheme)) {
      throw localError('BACKEND_IO_ERROR', 'the schemes backend returned an invalid export');
    }
    if (typeof exported.exported_at !== 'string') throw localError('BACKEND_IO_ERROR', 'the schemes backend returned an invalid export');
    // The CLI wraps all successful replies with ok:true. A portable file must
    // contain only our strict envelope, so never download the transport wrapper.
    return { export: { schema: exported.schema, exported_at: exported.exported_at, scheme: exported.scheme } };
  }

  async importScheme(payload) {
    const envelope = payload && payload.export;
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw localError('INVALID_REQUEST', 'missing scheme export');
    }
    if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
    this._busy = true;
    try {
      // Validation, canonicalisation and creation all happen in the backend.
      // The imported scheme always receives a fresh ID; this call never writes
      // an existing scheme and never previews, applies or changes live audio.
      const saved = await this.bridge('scheme-import', [], envelope);
      if (!saved || !saved.id || !saved.revision) throw localError('BACKEND_IO_ERROR', 'the schemes backend returned no imported scheme');
      return { view: saved };
    } finally {
      this._busy = false;
    }
  }

  _dropPlans(predicate) {
    for (const [token, plan] of this._plans) if (predicate(plan)) this._plans.delete(token);
  }

  _chooseProfile(catalog) {
    const usable = typeof this.plugin._usableProfiles === 'function'
      ? this.plugin._usableProfiles(catalog)
      : (catalog.profiles || []).filter(function (item) { return item.available === true; });
    if (!usable.length) throw localError('CARD_NOT_FOUND', 'no connected playback card is available for the preview');
    const configured = String(this.plugin.config && this.plugin.config.card_profile || '');
    return usable.find(function (item) { return item.id === configured; }) || usable[0];
  }

  _safePreview(preview) {
    const fields = ['schema', 'profile_id', 'scheme_id', 'revision', 'current_revision', 'is_current', 'card',
      'selected', 'preview_basis', 'inputs', 'dsp_profile_id', 'candidate_sha256', 'fingerprint', 'warnings', 'output_quality'];
    const result = {};
    for (const field of fields) if (Object.prototype.hasOwnProperty.call(preview, field)) result[field] = preview[field];
    return result;
  }

  async preview(sessionKey, payload) {
    const id = String((payload && payload.id) || '');
    const revision = Number(payload && payload.revision);
    if (!SCHEME_ID.test(id) || !Number.isInteger(revision) || revision < 1) throw localError('INVALID_REQUEST', 'invalid preview request');
    const view = await this._view(id);
    if (view.revision.revision !== revision || revision !== view.current_revision) {
      throw localError('PLAN_STALE', 'preview must use the current saved revision');
    }
    const catalog = await this._catalog();
    const profile = this._chooseProfile(catalog);
    const preview = await this.bridge('scheme-preview', [
      '--state-root', this.stateRoot, '--profile', profile.id, '--scheme-id', id, '--revision', String(revision),
      ...(typeof this.plugin._qualityArgs === 'function' ? this.plugin._qualityArgs() : []),
    ]);
    if (!preview || !SHA256.test(String(preview.fingerprint || '')) || preview.scheme_id !== id || preview.revision !== revision) {
      throw localError('BACKEND_IO_ERROR', 'the backend returned an incomplete preview');
    }
    if (preview.is_current === false || preview.current_revision !== revision) {
      throw localError('PLAN_STALE', 'the scheme changed while it was being prepared');
    }
    const token = crypto.randomBytes(24).toString('base64url');
    const now = Date.now();
    for (const [key, plan] of this._plans) if (now >= plan.expiresAt || plan.used) this._plans.delete(key);
    while (this._plans.size >= 32) this._plans.delete(this._plans.keys().next().value);
    this._plans.set(token, {
      session: sessionKey, schemeId: id, revision, profileId: preview.profile_id, fingerprint: preview.fingerprint,
      outputQuality: preview.output_quality, expiresAt: now + this.previewTtlMs, used: false,
    });
    return { preview: this._safePreview(preview), confirm_token: token, expires_at: now + this.previewTtlMs };
  }

  async apply(sessionKey, payload) {
    if (!payload || payload.confirmed !== true) throw localError('CONFIRMATION_REQUIRED', 'explicit confirmation is required');
    if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
    const token = String(payload.confirm_token || '');
    const plan = this._plans.get(token);
    if (!plan || plan.used || plan.session !== sessionKey || Date.now() >= plan.expiresAt) {
      throw localError('NO_PENDING_PREVIEW', 'preview again before switching');
    }
    // One-use and consumed synchronously before any await. A double click,
    // retry, or a second tab cannot start a second live switch.
    this._plans.delete(token);
    this._busy = true;
    try {
      if (this.runtime) await this.runtime.stopTest('apply');
      // Best-effort fade around the same guarded switch.  A disconnected
      // runtime must not prevent applying a scheme (it may be the recovery
      // path), but when it is available the output is faded to silence before
      // the service can stop and is restored only after the attempt settles.
      let fade = null;
      if (this.runtime) {
        try { fade = await this.runtime.beginSchemeFade(); }
        catch (error) { this.log('warn', `scheme fade-out unavailable: ${(error && error.message) || error}`); }
      }
      let result = null;
      let applyError = null;
      try {
        result = await this.bridge('scheme-apply', [
          '--profile', plan.profileId, '--scheme-id', plan.schemeId, '--revision', String(plan.revision),
          '--expected-fingerprint', plan.fingerprint, '--data-root', this.dataRoot, '--history-root', this.historyRoot,
          ...(plan.outputQuality ? [
            '--output-rate', plan.outputQuality.output_rate || 'auto',
            '--output-format', plan.outputQuality.output_format || 'auto',
            '--resampler-profile', plan.outputQuality.resampler_profile || 'Balanced',
          ] : []),
        ], undefined, { elevated: true, timeoutMs: 120000 });
      } catch (error) { applyError = error; }
      let fadeError = null;
      if (fade) {
        try { await this.runtime.finishSchemeFade(fade); }
        catch (error) { fadeError = error; this.log('error', `scheme fade-in failed: ${(error && error.message) || error}`); }
      }
      if (applyError) throw applyError;
      if (fadeError) throw fadeError;
      if (!result || result.ok !== true || result.verified_live !== true) {
        throw localError('UNKNOWN', 'backend returned without verified live state');
      }
      // An automatic USB profile is not written into the plugin's saved
      // settings until a live apply succeeds.  Remember the card the backend
      // actually used, so the Volumio settings page and the next Workbench
      // preview keep targeting it instead of falling back to a stale profile.
      try {
        this.plugin._ensureConfig();
        this.plugin.config.card_profile = plan.profileId;
        this.plugin._saveConfig();
        if (typeof this.plugin._pushUI === 'function') this.plugin._pushUI();
      } catch (error) {
        this.log('warn', `could not save applied card profile: ${(error && error.message) || error}`);
      }
      this._dropPlans(function (item) { return item.schemeId === plan.schemeId; });
      return { verified_live: true, scheme_id: plan.schemeId, revision: plan.revision };
    } catch (error) {
      const info = this.errorInfo(error);
      if (error && error.rolled_back) info.rolled_back = true;
      const wrapped = localError(info.code, info.message);
      wrapped.rolled_back = Boolean(error && error.rolled_back);
      throw wrapped;
    } finally {
      this._busy = false;
    }
  }

  async language(payload) {
    const lang = String((payload && payload.language) || '').toLowerCase();
    if (lang !== 'en' && lang !== 'ru') throw localError('INVALID_REQUEST', 'unsupported language');
    this.plugin._ensureConfig();
    this.plugin.config.ui_lang = lang;
    this.plugin._saveConfig();
    try { this.plugin._pushUI(); } catch (_) { /* the page still switches */ }
    return { language: lang };
  }

  async quality(payload) {
    if (!this.plugin || typeof this.plugin.outputQualitySave !== 'function') {
      throw localError('INVALID_REQUEST', 'output quality cannot be saved');
    }
    const result = await this.plugin.outputQualitySave(payload);
    if (!result || result.ok !== true) {
      throw localError('INVALID_REQUEST', (result && result.error && result.error.message) || 'unsupported output quality');
    }
    return { output_quality: result.output_quality };
  }

  _urls() {
    const urls = [];
    if (this.publicUrl) urls.push(String(this.publicUrl).replace(/\/?$/, '/'));
    const interfaces = os.networkInterfaces();
    const privateRanges = []; const other = [];
    for (const entries of Object.values(interfaces)) {
      for (const entry of entries || []) {
        if (entry.family !== 'IPv4' || entry.internal) continue;
        const url = `http://${entry.address}:${this.port}/`;
        if (urls.includes(url) || other.includes(url) || privateRanges.includes(url)) continue;
        const octets = entry.address.split('.').map(Number);
        const isPrivate = octets[0] === 10 || (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31)
          || (octets[0] === 192 && octets[1] === 168);
        if (isPrivate) privateRanges.push(url); else other.push(url);
      }
    }
    urls.push(...privateRanges, ...other);
    if (!urls.length) urls.push(`http://127.0.0.1:${this.port}/`);
    return urls;
  }

  info() {
    const pin = this.pin();
    const pinReady = this.pinReady();
    return {
      running: Boolean(this._server && this._server.listening), port: this.port, host: this.host,
      urls: this._urls(), primaryUrl: this._urls()[0], pin: pinReady ? pin : '', defaultPin: pin === '0000',
      pinReady, pinMode: this.plugin && this.plugin.config && this.plugin.config.pin_mode === 'auto' ? 'auto' : 'manual',
    };
  }

  // -------------------------------- HTTP -----------------------------------

  _send(res, status, body, headers) {
    const payload = Buffer.from(body || '');
    res.writeHead(status, Object.assign({
      'Content-Length': payload.length, 'Content-Type': 'text/plain; charset=utf-8',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
    }, headers || {}));
    res.end(payload);
  }

  _json(res, status, value) {
    this._send(res, status, JSON.stringify(value), { 'Content-Type': 'application/json; charset=utf-8' });
  }

  _fail(res, status, error) {
    const info = error && error.code ? error : localError('UNKNOWN', 'request failed');
    const body = { ok: false, error: { code: info.code, message: info.message || info.code } };
    if (info.rolled_back) body.error.rolled_back = true;
    this._json(res, status, body);
  }

  _static(res, pathname, headOnly) {
    const names = { '/': 'index.html', '/index.html': 'index.html', '/workbench.css': 'workbench.css',
      '/workbench.js': 'workbench.js', '/favicon.svg': 'favicon.svg' };
    const name = names[pathname];
    if (!name) return false;
    let data;
    try { data = fs.readFileSync(path.join(this.staticDir, name)); } catch (_) { return false; }
    const headers = {
      'Content-Type': MIME[path.extname(name)] || 'application/octet-stream',
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (headOnly) {
      const bytes = Buffer.byteLength(data);
      delete headers['Content-Type'];
      res.writeHead(200, Object.assign(headers, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Content-Length': bytes }));
      res.end();
    } else {
      res.writeHead(200, Object.assign(headers, { 'Content-Length': data.length }));
      res.end(data);
    }
    return true;
  }

  _readJson(req) {
    return new Promise((resolve, reject) => {
      const declared = Number(req.headers['content-length'] || 0);
      if (declared > BODY_LIMIT) { reject(localError('PAYLOAD_TOO_LARGE', 'request body is too large')); req.resume(); return; }
      const chunks = [];
      let size = 0;
      let failed = false;
      req.on('data', (chunk) => {
        if (failed) return;
        size += chunk.length;
        if (size > BODY_LIMIT) { failed = true; reject(localError('PAYLOAD_TOO_LARGE', 'request body is too large')); req.resume(); return; }
        chunks.push(chunk);
      });
      req.on('error', () => { if (!failed) { failed = true; reject(localError('INVALID_REQUEST', 'request stream failed')); } });
      req.on('end', () => {
        if (failed) return;
        const text = Buffer.concat(chunks).toString('utf8');
        let value;
        try { value = text ? JSON.parse(text) : {}; } catch (_) { reject(localError('INVALID_JSON', 'request body must be JSON')); return; }
        if (!value || typeof value !== 'object' || Array.isArray(value)) { reject(localError('INVALID_REQUEST', 'request body must be an object')); return; }
        resolve(value);
      });
    });
  }

  _originOk(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const parsed = new URL(origin);
      return parsed.protocol === 'http:' && parsed.host === String(req.headers.host || '');
    } catch (_) { return false; }
  }

  async _api(req, res, url) {
    const method = req.method || 'GET';
    const route = url.pathname;
    const post = method === 'POST';
    if (post) {
      if (!this._originOk(req)) { this._fail(res, 403, localError('ORIGIN_REFUSED', 'cross-origin request refused')); return; }
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type'] || ''))) {
        this._fail(res, 415, localError('JSON_REQUIRED', 'Content-Type: application/json is required')); return;
      }
    }
    let body;
    try { if (post) body = await this._readJson(req); } catch (error) {
      this._fail(res, error.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400, error); return;
    }

    if (route === '/api/pair' && post) {
      try {
        const result = this.pair(body.code);
        this._send(res, 200, JSON.stringify({ ok: true, csrf_token: result.session.csrf, language: this.plugin._lang() }), {
          'Content-Type': 'application/json; charset=utf-8',
          'Set-Cookie': `${NAME}=${result.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(this.sessionTtlMs / 1000)}`,
        });
      } catch (error) {
        this._fail(res, error.code === 'PAIR_RATE_LIMITED' ? 429 : 401, error);
      }
      return;
    }

    const auth = this._session(req);
    if (!auth) {
      this._json(res, 401, { ok: false, error: { code: 'AUTH_REQUIRED', message: 'pair this browser first' }, language: this.plugin._lang() });
      return;
    }
    const csrfGood = post && req.headers['x-dspstudio-csrf'] === auth.session.csrf;
    if (post && !csrfGood) { this._fail(res, 403, localError('CSRF_REFUSED', 'page confirmation token is missing')); return; }

    const routes = {
      'GET /api/state': async () => [200, { ok: true, csrf_token: auth.session.csrf, state: await this.state() }],
      'POST /api/open': async () => [200, { ok: true, ...(await this.open(body.id)) }],
      'POST /api/create': async () => [200, { ok: true, ...(await this.create(body)) }],
      'POST /api/save': async () => [200, { ok: true, ...(await this.save(body)) }],
      'POST /api/delete': async () => [200, { ok: true, ...(await this.deleteScheme(body)) }],
      'POST /api/scheme-export': async () => [200, { ok: true, ...(await this.exportScheme(body)) }],
      'POST /api/scheme-import': async () => [200, { ok: true, ...(await this.importScheme(body)) }],
      'POST /api/preview': async () => [200, { ok: true, ...(await this.preview(auth.key, body)) }],
      'POST /api/apply': async () => [200, { ok: true, ...(await this.apply(auth.key, body)) }],
      'POST /api/audio/restart': async () => [200, { ok: true, ...(await this.restartAudio()) }],
      'POST /api/language': async () => [200, { ok: true, ...(await this.language(body)) }],
      'POST /api/output-quality': async () => [200, { ok: true, ...(await this.quality(body)) }],
      'POST /api/logout': async () => { this.revoke(auth.key); return [200, { ok: true }]; },
      'GET /api/runtime': async () => [200, { ok: true, runtime: await this._runtimeSnapshot() }],
      'GET /api/playback': async () => [200, { ok: true, playback: await this.playback.getState() }],
      'POST /api/playback/toggle': async () => {
        if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
        return [200, { ok: true, playback: await this.playback.toggle() }];
      },
      'POST /api/runtime/mute': async () => {
        if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
        const runtime = await this._runtimeReady();
        const state = body.output !== undefined
          ? await runtime.setOutputMute(Number(body.output), body.mute)
          : await runtime.setInputMute(body.input, body.mute);
        return [200, { ok: true, runtime: state }];
      },
      'POST /api/runtime/bypass': async () => {
        if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
        const runtime = await this._runtimeReady();
        return [200, { ok: true, runtime: await runtime.setBypass(body.name, body.bypass, { crossover_acknowledged: body.crossover_acknowledged === true }) }];
      },
      'POST /api/runtime/test': async () => {
        if (this._busy) throw localError('WORKBENCH_BUSY', 'another operation is in progress');
        const runtime = await this._runtimeReady();
        let target;
        if (body.kind === 'input') target = { kind: 'input', input: body.input };
        else if (body.kind === 'output') target = { kind: 'output', output: body.output };
        return [200, { ok: true, runtime: body.cancel === true ? await runtime.stopTest('requested') : await runtime.startTest(target) }];
      },
    };
    const handler = routes[`${method} ${route}`];
    if (!handler) {
      const known = Object.keys(routes).some(function (entry) { return entry.endsWith(` ${route}`); });
      if (known) this._fail(res, 405, localError('METHOD_NOT_ALLOWED', 'method not allowed'));
      else this._fail(res, 404, localError('NOT_FOUND', 'not found'));
      return;
    }
    let status;
    let result;
    try { [status, result] = await handler(); } catch (error) {
      const code = error && error.code;
      if (code === 'WORKBENCH_BUSY' || code === 'TEST_BUSY' || code === 'TEST_ACTIVE' || code === 'TEST_RESTORE_CONFLICT') this._fail(res, 409, error);
      else if (code === 'PAYLOAD_TOO_LARGE') this._fail(res, 413, error);
      else if (code === 'INVALID_REQUEST' || code === 'INVALID_JSON' || code === 'SCHEME_IMPORT_INVALID') this._fail(res, 400, error);
      else if (code === 'NO_PERSONAL_SCHEME' || code === 'SCHEME_NOT_FOUND' || code === 'BYPASS_NODE_NOT_FOUND') this._fail(res, 404, error);
      else if (code === 'NO_PENDING_PREVIEW' || code === 'CONFIRMATION_REQUIRED' || code === 'CROSSOVER_BYPASS_CONFIRMATION_REQUIRED' || code === 'SCHEME_REVISION_CONFLICT' || code === 'PLAN_STALE') this._fail(res, 409, error);
      else if (code === 'CARD_NOT_FOUND') this._fail(res, 422, error);
      else this._fail(res, 502, error);
      return;
    }
    const headers = {};
    if (route === '/api/logout') headers['Set-Cookie'] = `${NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
    this._send(res, status, JSON.stringify(result), Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers));
  }

  async _handle(req, res) {
    let url;
    try { url = new URL(req.url || '/', 'http://workbench.local'); } catch (_) { this._send(res, 400, 'Bad request'); return; }
    if (url.pathname.startsWith('/api/')) { await this._api(req, res, url); return; }
    const method = req.method || 'GET';
    if (method !== 'GET' && method !== 'HEAD') { this._send(res, 405, 'Method not allowed', { Allow: 'GET, HEAD' }); return; }
    if (!this._static(res, url.pathname, method === 'HEAD')) this._send(res, 404, 'Not found');
  }

  start() {
    if (this._server && this._server.listening) return Promise.resolve(this.info());
    if (this._server) return Promise.reject(localError('WORKBENCH_BUSY', 'workbench server is starting or stopping'));
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        Promise.resolve(this._handle(req, res)).catch((error) => {
          this.log('error', `request failed: ${error && error.message ? error.message : error}`);
          if (!res.headersSent) this._send(res, 500, 'Internal server error');
          else if (!res.writableEnded) res.end();
        });
      });
      server.headersTimeout = 15000;
      server.requestTimeout = 30000;
      server.keepAliveTimeout = 5000;
      this._server = server;
      const failed = (error) => { this._server = null; reject(error); };
      server.once('error', failed);
      server.listen(this.port, this.host, () => {
        server.removeListener('error', failed);
        server.on('error', (error) => this.log('error', `server error: ${error.message}`));
        const address = server.address();
        if (address && typeof address === 'object') this.port = address.port;
        this.plugin._workbench = this;
        this.log('info', `listening on ${this.host}:${this.port} for local pairing`);
        if (this._runtimeSetting !== false && !this.runtime) {
          const options = this._runtimeSetting === true ? {} : (this._runtimeSetting || {});
          this.runtime = new WorkbenchRuntime(Object.assign({
            activeConfigPath: path.join(this.stateRoot, 'configs', 'active.yml'),
            log: (level, message) => this.log(level, message),
          }, options));
          this.runtime.start();
        }
        resolve(this.info());
      });
    });
  }

  async _runtimeReady() {
    if (!this.runtime) throw localError('CAMILLA_UNAVAILABLE', 'live metering is not enabled for this workbench');
    await Promise.resolve();
    return this.runtime;
  }

  async _runtimeSnapshot() {
    if (!this.runtime) return { connected: false, state: '', error: '', inputs: [], outputs: [], bypass_nodes: [], test: null, updated_at: 0 };
    return this.runtime.snapshot();
  }

  async stop() {
    this._sessions.clear();
    this._plans.clear();
    if (this.runtime) { const runtime = this.runtime; this.runtime = null; await runtime.stop(); }
    if (!this._server) return;
    const server = this._server;
    this._server = null;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      try { server.close(finish); } catch (_) { finish(); }
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections(); } catch (_) {}
      setTimeout(finish, 1500).unref();
    });
  }
}

module.exports = { WorkbenchServer, localError, parseCookies, NAME };
