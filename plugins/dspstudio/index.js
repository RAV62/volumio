'use strict';

/*
 * Raspberry DSP Studio — Volumio settings master.
 *
 * The plugin owns preferences, two language dictionaries, previews and the two
 * explicit confirmation steps.  It does not contain DSP or ALSA code: all YAML
 * comes from the installed dspstudio renderer and live changes go through its
 * existing guarded apply command (stop, probe, check, activate, verify, rollback).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

let libQ = null;
try {
  libQ = require('kew');
} catch (_) {
  try {
    // Volumio's plugin manager checks the exact promise type returned by
    // onStart/onStop.  Installed plugins can resolve the bundled kew module.
    libQ = require('/volumio/node_modules/kew');
  } catch (_) {
    // Local unit tests use native promises.
    libQ = null;
  }
}

const PLUGIN_NAME = 'dspstudio';
const PLUGIN_TYPE = 'audio_interface';
const ROOT = process.env.DSPSTUDIO_ROOT || '/home/volumio/dsp-studio';
const PYTHON = process.env.DSPSTUDIO_PYTHON || 'python3';
const BRIDGE = path.join(__dirname, 'backend', 'bridge.py');
const ELEVATED_HELPER = process.env.DSPSTUDIO_ELEVATED_HELPER || '/usr/local/sbin/dspstudio-volumio-apply';
const PLAN_ID = /^[a-f0-9]{24}$/;
const DEFAULTS = {
  schema: 'dspstudio.volumio.settings.v1',
  ui_lang: 'en',
  card_profile: '',
  template_id: 'stereo_2_0',
  confirm_apply: false,
};

function PluginError(code, message) {
  this.name = 'PluginError';
  this.code = code;
  this.message = message || code;
  this.stack = new Error(this.message).stack;
}
PluginError.prototype = Object.create(Error.prototype);
PluginError.prototype.constructor = PluginError;

function defer() {
  if (libQ && typeof libQ.defer === 'function') return libQ.defer();
  let resolve;
  let reject;
  const promise = new Promise(function (ok, bad) {
    resolve = ok;
    reject = bad;
  });
  return { promise, resolve, reject };
}

function resolved() {
  if (libQ && typeof libQ.resolve === 'function') return libQ.resolve();
  return Promise.resolve();
}

function DSPStudio(context) {
  this.context = context;
  this.commandRouter = context.coreCommand;
  this.logger = context.logger || console;
  this._applying = false;
  this._configReady = false;
  this.config = {};
}

// --------------------------- local files and strings -----------------------

DSPStudio.prototype._ensureConfig = function () {
  if (this._configReady) return;
  let configFile;
  try {
    configFile = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
  } catch (_) {
    configFile = path.join(__dirname, 'config.json');
  }
  this.configFile = configFile;
  this.dataDir = path.dirname(configFile);
  fs.mkdirSync(this.dataDir, { recursive: true });
  this.plansDir = path.join(this.dataDir, 'plans');
  this.evidenceDir = path.join(this.dataDir, 'evidence');
  this.pendingFile = path.join(this.dataDir, 'pending.json');
  this.lastResultFile = path.join(this.dataDir, 'last-result.json');
  fs.mkdirSync(this.plansDir, { recursive: true });
  fs.mkdirSync(this.evidenceDir, { recursive: true });
  let data = {};
  try {
    data = JSON.parse(fs.readFileSync(configFile, 'utf8') || '{}');
  } catch (_) {
    data = {};
  }
  this.config = Object.assign({}, DEFAULTS, data);
  this.config.ui_lang = this.config.ui_lang === 'ru' ? 'ru' : 'en';
  this.config.confirm_apply = false;
  this.config.template_id = typeof this.config.template_id === 'string' ? this.config.template_id : DEFAULTS.template_id;
  this.config.card_profile = typeof this.config.card_profile === 'string' ? this.config.card_profile : '';
  this._configReady = true;
};

DSPStudio.prototype._lang = function () {
  this._ensureConfig();
  return this.config.ui_lang === 'ru' ? 'ru' : 'en';
};

DSPStudio.prototype._dict = function () {
  const lang = this._lang();
  const file = path.join(__dirname, 'i18n', `strings_${lang}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

DSPStudio.prototype._t = function (key, params) {
  const dict = this._dict();
  let text = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : key;
  if (params) {
    text = text.replace(/\{([a-zA-Z0-9_]+)\}/g, function (whole, name) {
      return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole;
    });
  }
  return text;
};

DSPStudio.prototype._writeJson = function (file, value) {
  const directory = path.dirname(file);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temporary, file);
};

DSPStudio.prototype._atomicWrite = function (file, bytes) {
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temporary, bytes);
  fs.renameSync(temporary, file);
};

DSPStudio.prototype._saveConfig = function () {
  this._ensureConfig();
  this.config.confirm_apply = false;
  const persisted = Object.assign({}, DEFAULTS, this.config);
  this._writeJson(this.configFile, persisted);
};

DSPStudio.prototype._sha256 = function (bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
};

DSPStudio.prototype._value = function (payload, key) {
  if (!payload || !Object.prototype.hasOwnProperty.call(payload, key)) return undefined;
  let value = payload[key];
  if (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')) value = value.value;
  return value;
};

DSPStudio.prototype._truthy = function (value) {
  if (value === true || value === 1) return true;
  if (typeof value === 'string' && ['true', '1', 'on', 'yes'].indexOf(value.trim().toLowerCase()) !== -1) return true;
  return false;
};

DSPStudio.prototype._errorText = function (error) {
  const code = error && error.code ? String(error.code) : 'UNKNOWN';
  const key = `error.${code}`;
  const dict = this._dict();
  if (Object.prototype.hasOwnProperty.call(dict, key)) return this._t(key);
  return (error && error.message) || this._t('error.UNKNOWN');
};

DSPStudio.prototype._notify = function (key, type, params) {
  const message = this._t(key, params);
  try {
    this.commandRouter.pushToastMessage(type || 'info', this._t('toast.title'), message);
  } catch (error) {
    this.logger.error(`[dspstudio] toast failed: ${error.message}`);
  }
};

DSPStudio.prototype._log = function (level, message) {
  try {
    if (this.logger && typeof this.logger[level] === 'function') this.logger[level](`[dspstudio] ${message}`);
  } catch (_) {
    // Logging must never alter an audio operation.
  }
};

// ------------------------- existing backend interface ----------------------

DSPStudio.prototype._runBridge = function (args, options) {
  const settings = options || {};
  let executable = PYTHON;
  let argv = ['-B', BRIDGE].concat(args);
  if (settings.elevated && typeof process.getuid === 'function' && process.getuid() !== 0) {
    // The passwordless helper is a root-owned launcher.  Never ask sudo to
    // execute the user-writable bridge or a user-selected executable path.
    const profileAt = args.indexOf('--profile');
    const templateAt = args.indexOf('--template');
    if (args[0] !== 'apply' || profileAt < 0 || templateAt < 0) {
      return Promise.reject(new PluginError('NEEDS_ROOT', 'the privileged helper only accepts a preview-to-apply request'));
    }
    executable = 'sudo';
    argv = ['-n', ELEVATED_HELPER, args[profileAt + 1], args[templateAt + 1]];
  }
  return new Promise(function (resolve, reject) {
    let child;
    try {
      child = spawn(executable, argv, {
        cwd: ROOT,
        shell: false,
        windowsHide: true,
        env: Object.assign({}, process.env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1' }),
      });
    } catch (error) {
      reject(new PluginError('BACKEND_IO_ERROR', error.message));
      return;
    }
    let stdout = '';
    let stderr = '';
    let finished = false;
    let overflow = false;
    const timer = setTimeout(function () {
      if (finished) return;
      overflow = true;
      try {
        child.kill('SIGTERM');
      } catch (_) {
        // The close handler still settles the promise.
      }
    }, settings.timeoutMs || 20000);
    child.stdout.on('data', function (chunk) {
      stdout += chunk.toString('utf8');
      if (stdout.length > 4 * 1024 * 1024) {
        overflow = true;
        try {
          child.kill('SIGTERM');
        } catch (_) {}
      }
    });
    child.stderr.on('data', function (chunk) {
      stderr += chunk.toString('utf8');
      if (stderr.length > 256 * 1024) stderr = stderr.slice(-256 * 1024);
    });
    child.on('error', function (error) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      reject(new PluginError('BACKEND_IO_ERROR', error.message));
    });
    child.on('close', function (code, signal) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (overflow) {
        reject(new PluginError('BACKEND_IO_ERROR', signal ? `backend stopped (${signal})` : 'backend output limit exceeded'));
        return;
      }
      const lines = stdout.trim();
      let parsed;
      try {
        parsed = JSON.parse(lines);
      } catch (_) {
        const detail = (stderr || stdout || '').trim().split(/\r?\n/).slice(-2).join(' ');
        const permission = /password is required|a terminal is required|not allowed to execute/i.test(detail);
        reject(new PluginError(permission ? 'NEEDS_ROOT' : 'BACKEND_IO_ERROR', detail || `backend exited with code ${code}`));
        return;
      }
      if (parsed && parsed.ok === false) {
        const info = parsed.error || {};
        const error = new PluginError(info.code || 'UNKNOWN', info.message || 'backend refused the request');
        if (info.details) error.details = info.details;
        if (info.rolled_back || parsed.rolled_back) error.rolled_back = true;
        reject(error);
        return;
      }
      if (code !== 0) {
        reject(new PluginError('BACKEND_IO_ERROR', `backend exited with code ${code}`));
        return;
      }
      resolve(parsed);
    });
  });
};

DSPStudio.prototype.restStatus = function () {
  return this._runBridge(['catalog', '--root', ROOT]).catch(function (error) {
    return { ok: false, error: { code: error.code || 'UNKNOWN', message: error.message } };
  });
};

// ----------------------------- preview and plan ----------------------------

DSPStudio.prototype._availableSelection = function (catalog, profile, template) {
  const profiles = (catalog.profiles || []).filter(function (item) {
    return item.available;
  });
  const templates = (catalog.templates || []).filter(function (item) {
    return item.available;
  });
  if (profile && !profiles.some(function (item) {
    return item.id === profile;
  })) throw new PluginError('INVALID_REQUEST', 'selected card profile is unavailable');
  if (!profiles.some(function (item) {
    return item.id === profile;
  })) throw new PluginError('INVALID_REQUEST', 'no available card profile selected');
  if (!templates.some(function (item) {
    return item.id === template;
  })) throw new PluginError('INVALID_REQUEST', 'selected template is unavailable');
};

DSPStudio.prototype._createPreview = async function (profile, template) {
  const catalog = await this._runBridge(['catalog', '--root', ROOT]);
  this._availableSelection(catalog, profile, template);
  const preview = await this._runBridge(['preview', '--root', ROOT, '--profile', profile, '--template', template]);
  const planId = crypto.randomBytes(12).toString('hex');
  const folder = path.join(this.plansDir, planId);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const plan = {
    schema: 'dspstudio.volumio.plan.v1',
    plan_id: planId,
    created_utc: new Date().toISOString(),
    profile_id: profile,
    template_id: template,
    fingerprint: preview.fingerprint,
    candidate_sha256: preview.candidate_sha256,
    inputs: preview.inputs,
    selected: preview.selected,
    preview_basis: preview.preview_basis,
    card: preview.card,
    dsp_profile_id: preview.dsp_profile_id,
  };
  this._atomicWrite(path.join(folder, 'candidate.yml'), Buffer.from(preview.candidate_yaml, 'utf8'));
  this._writeJson(path.join(folder, 'plan.json'), plan);
  this._writeJson(this.pendingFile, { plan_id: planId });
  return plan;
};

DSPStudio.prototype._pending = function () {
  this._ensureConfig();
  let pending;
  try {
    pending = JSON.parse(fs.readFileSync(this.pendingFile, 'utf8'));
  } catch (_) {
    return null;
  }
  if (!pending || !PLAN_ID.test(String(pending.plan_id || ''))) return null;
  const folder = path.join(this.plansDir, pending.plan_id);
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(folder, 'plan.json'), 'utf8'));
    if (!plan || plan.plan_id !== pending.plan_id || !plan.fingerprint) return null;
    return { plan, folder, candidateFile: path.join(folder, 'candidate.yml') };
  } catch (_) {
    return null;
  }
};

DSPStudio.prototype._verify = async function (plan, candidateFile) {
  let bytes;
  try {
    bytes = fs.readFileSync(candidateFile);
  } catch (_) {
    throw new PluginError('PLAN_STALE', 'candidate file is missing');
  }
  if (this._sha256(bytes) !== plan.candidate_sha256) throw new PluginError('CANDIDATE_CHANGED', 'candidate differs from plan');
  let fresh;
  try {
    fresh = await this._runBridge([
      'preview', '--root', ROOT, '--profile', plan.profile_id, '--template', plan.template_id,
    ]);
  } catch (error) {
    if (error.code === 'INVALID_REQUEST' || error.code === 'CARD_NOT_FOUND' || error.code === 'BACKEND_NOT_FOUND') {
      throw new PluginError('PLAN_STALE', error.message);
    }
    throw error;
  }
  if (fresh.fingerprint !== plan.fingerprint || fresh.candidate_sha256 !== plan.candidate_sha256) {
    throw new PluginError('PLAN_STALE', 'active config or backend inputs changed since preview');
  }
  return fresh;
};

DSPStudio.prototype._lastResult = function () {
  this._ensureConfig();
  try {
    return JSON.parse(fs.readFileSync(this.lastResultFile, 'utf8'));
  } catch (_) {
    return null;
  }
};

// -------------------------------- settings ---------------------------------

DSPStudio.prototype.languageSave = async function (payload) {
  this._ensureConfig();
  const requested = String(this._value(payload, 'ui_lang') || '').toLowerCase();
  if (requested !== 'en' && requested !== 'ru') {
    this._notify('toast.previewFailed', 'error', { message: this._t('error.INVALID_REQUEST') });
    return { ok: false, error: { code: 'INVALID_REQUEST' } };
  }
  this.config.ui_lang = requested;
  this._saveConfig();
  this._notify('toast.languageSaved', 'success');
  this._pushUI();
  return { ok: true, ui_lang: requested };
};

DSPStudio.prototype.saveAndPreview = async function (payload) {
  this._ensureConfig();
  try {
    if (this._applying) throw new PluginError('APPLY_BUSY', 'apply in progress');
    const profile = String(this._value(payload, 'card_profile') || '');
    const template = String(this._value(payload, 'template_id') || '');
    const catalog = await this._runBridge(['catalog', '--root', ROOT]);
    this._availableSelection(catalog, profile, template);
    this.config.card_profile = profile;
    this.config.template_id = template;
    this._saveConfig();
    const plan = await this._createPreview(profile, template);
    this._notify('toast.previewReady', 'info');
    this._pushUI();
    return { ok: true, plan_id: plan.plan_id, fingerprint: plan.fingerprint, candidate_sha256: plan.candidate_sha256 };
  } catch (error) {
    this._log('error', `preview failed: ${error.code || ''} ${error.message || error}`);
    this._notify('toast.previewFailed', 'error', { message: this._errorText(error) });
    return { ok: false, error: { code: error.code || 'UNKNOWN', message: this._errorText(error) } };
  }
};

DSPStudio.prototype.applyConfirmed = async function (payload) {
  this._ensureConfig();
  if (this._applying) {
    this._notify('toast.busy', 'info');
    return { ok: false, error: { code: 'APPLY_BUSY', message: this._t('error.APPLY_BUSY') } };
  }
  this._applying = true;
  const item = this._pending();
  const plan = item ? item.plan : null;
  const planId = plan ? plan.plan_id : 'none';
  try {
    if (!this._truthy(this._value(payload, 'confirm_apply'))) {
      throw new PluginError('CONFIRMATION_REQUIRED', 'explicit confirmation is required');
    }
    if (!item) throw new PluginError('NO_PENDING_PREVIEW', 'no pending preview');
    if (this.config.card_profile !== plan.profile_id || this.config.template_id !== plan.template_id) {
      throw new PluginError('PLAN_STALE', 'selection changed after preview');
    }
    await this._verify(plan, item.candidateFile);
    // Consume the confirmation before the live operation. If apply fails, the
    // operator must inspect the result and explicitly enable it again.
    this.config.confirm_apply = false;
    this._saveConfig();
    this._log('info', `apply plan ${planId} profile=${plan.profile_id} template=${plan.template_id}`);
    this.evidenceDir = path.join(this.dataDir, 'evidence');
    const evidenceFile = path.join(this.evidenceDir, `${planId}.json`);
    const result = await this._runBridge([
      'apply', '--root', ROOT, '--profile', plan.profile_id, '--template', plan.template_id, '--evidence', evidenceFile,
    ], { elevated: true, timeoutMs: 120000 });
    if (!result || result.ok !== true || result.verified_live !== true) {
      throw new PluginError('UNKNOWN', 'backend returned without verified live state');
    }
    this._writeJson(this.lastResultFile, {
      schema: 'dspstudio.volumio.apply_result.v1',
      ok: true,
      plan_id: planId,
      finished_utc: new Date().toISOString(),
      active_sha256_after: result.active_sha256_after || null,
      evidence_file: result.evidence_file || null,
    });
    try {
      fs.unlinkSync(this.pendingFile);
    } catch (_) {
      // The active hash in the completed evidence makes the old plan stale anyway.
    }
    this._notify('toast.applySuccess', 'success');
    this._pushUI();
    return { ok: true, plan_id: planId, verified_live: true };
  } catch (error) {
    this._log('error', `apply plan ${planId} failed: ${error.code || ''} ${error.message || error}`);
    const message = this._errorText(error);
    try {
      this._writeJson(this.lastResultFile, {
        schema: 'dspstudio.volumio.apply_result.v1',
        ok: false,
        plan_id: planId,
        finished_utc: new Date().toISOString(),
        code: error.code || 'UNKNOWN',
        message,
      });
    } catch (_) {}
    const toastKey = error.code === 'CONFIRMATION_REQUIRED' ? 'toast.confirmationRequired'
      : error.code === 'NO_PENDING_PREVIEW' ? 'toast.noPlan' : 'toast.applyFailed';
    this._notify(toastKey, 'error', { message });
    this._pushUI();
    return { ok: false, error: { code: error.code || 'UNKNOWN', message, rolled_back: !!error.rolled_back } };
  } finally {
    this._applying = false;
  }
};

DSPStudio.prototype._pushUI = function () {
  const self = this;
  try {
    Promise.resolve(this.getUIConfig()).then(function (config) {
      self.commandRouter.broadcastMessage('pushUiConfig', config);
    }).catch(function (error) {
      self._log('debug', `UI refresh skipped: ${error.message || error}`);
    });
  } catch (error) {
    this._log('debug', `UI refresh skipped: ${error.message || error}`);
  }
};

// ------------------------------- native UI ---------------------------------

DSPStudio.prototype._row = function (id, labelKey, description) {
  return { id, type: 'text', element: 'text', label: this._t(labelKey), description: String(description || '') };
};

DSPStudio.prototype._buildUI = async function () {
  this._ensureConfig();
  const t = this._t.bind(this);
  const lang = this._lang();
  let catalog = null;
  let backendError = null;
  try {
    catalog = await this._runBridge(['catalog', '--root', ROOT]);
  } catch (error) {
    backendError = error;
  }

  const languageContent = [{
    id: 'ui_lang', element: 'select', label: t('language.label'),
    value: { value: lang, label: t('lang.name') },
    options: [
      { value: 'en', label: 'English' },
      { value: 'ru', label: 'Русский' },
    ],
  }];

  const setupContent = [];
  const statusContent = [];
  let profiles = [];
  let templates = [];
  let selectedProfile = '';
  let selectedTemplate = this.config.template_id;
  let pending = null;
  let pendingState = 'empty';
  let pendingVerification = '';

  if (backendError) {
    setupContent.push(this._row('setup_error', 'status.unavailable', t('status.unavailable', { message: this._errorText(backendError) })));
  } else {
    profiles = (catalog.profiles || []).filter(function (item) { return item.available; });
    templates = (catalog.templates || []).filter(function (item) { return item.available; });
    selectedProfile = profiles.some(function (p) { return p.id === this.config.card_profile; }, this)
      ? this.config.card_profile : (profiles[0] ? profiles[0].id : '');
    if (!templates.some(function (p) { return p.id === selectedTemplate; })) {
      selectedTemplate = templates[0] ? templates[0].id : '';
    }

    const profileOptions = profiles.map(function (item) {
      return {
        value: item.id,
        label: `${item.id} — ${item.card_id || '?'} · ${item.channels} ch`,
      };
    });
    if (!profileOptions.length) profileOptions.push({ value: '', label: t('status.hardware.none') });
    const profileValue = profileOptions.find(function (item) { return item.value === selectedProfile; }) || profileOptions[0];
    setupContent.push({
      id: 'card_profile', element: 'select', label: t('profile.label'), description: t('profile.desc'),
      value: { value: selectedProfile, label: profileValue.label },
      options: profileOptions,
    });
    const templateOptions = templates.map(function (item) {
      return { value: item.id, label: item.id === 'stereo_2_0' ? t('template.stereo.title') : t('template.four.title') };
    });
    if (!templateOptions.length) templateOptions.push({ value: '', label: t('status.unavailable', { message: '—' }) });
    const templateValue = templateOptions.find(function (item) { return item.value === selectedTemplate; }) || templateOptions[0];
    setupContent.push({
      id: 'template_id', element: 'select', label: t('template.label'), description: t('template.desc'),
      value: { value: selectedTemplate, label: templateValue.label },
      options: templateOptions,
    });

    const service = catalog.service || {};
    statusContent.push(this._row('status_service', 'status.service.label',
      service.error ? service.error : `${service.active_state || '?'}/${service.sub_state || '?'} · PID ${service.main_pid || '—'} · restarts ${service.restarts == null ? '—' : service.restarts}`));
    const active = catalog.active || {};
    let activeText;
    if (!active.exists) activeText = t('status.active.none');
    else {
      const matrix = active.matrix || '—';
      const dsp = active.dsp_profile || 'none';
      const rate = active.rate == null ? '—' : active.rate;
      const format = active.format || '—';
      const hash = active.sha256 || '—';
      activeText = lang === 'ru'
        ? `матрица ${matrix}; DSP ${dsp}; согласовано ${rate} Гц, ${format}; SHA-256 ${hash}`
        : `matrix ${matrix}; DSP ${dsp}; negotiated ${rate} Hz, ${format}; SHA-256 ${hash}`;
    }
    statusContent.push(this._row('status_active', 'status.active.label', activeText));
    const current = profiles.find(function (item) { return item.id === selectedProfile; });
    statusContent.push(this._row('status_hardware', 'status.hardware.label', current
      ? (lang === 'ru'
        ? `ALSA ${current.card_id}, устройство ${current.device}; каналов: ${current.channels}; состояние PCM: ${current.runtime ? current.runtime.state : '?'}`
        : `ALSA ${current.card_id}, device ${current.device}; ${current.channels} channels; PCM state ${current.runtime ? current.runtime.state : '?'}`)
      : t('status.hardware.none')));

    pending = this._pending();
    if (pending) {
      try {
        await this._verify(pending.plan, pending.candidateFile);
        pendingState = 'ready';
        pendingVerification = t('confirm.ready');
      } catch (error) {
        pendingState = 'stale';
        pendingVerification = error.code === 'BACKEND_IO_ERROR' || error.code === 'NEEDS_ROOT'
          ? t('status.unavailable', { message: this._errorText(error) }) : t('confirm.stale');
      }
      const p = pending.plan;
      const chosen = p.selected || {};
      const detail = lang === 'ru'
        ? `${p.template_id}; ${p.profile_id}; ${chosen.rate} Гц / ${chosen.format}; основа: ${p.preview_basis}; отпечаток: ${p.fingerprint}`
        : `${p.template_id}; ${p.profile_id}; ${chosen.rate} Hz / ${chosen.format}; basis: ${p.preview_basis}; fingerprint: ${p.fingerprint}`;
      statusContent.push(this._row('status_preview', 'status.preview.label', detail));
      statusContent.push(this._row('preview_route', 'template.label', p.template_id === 'four_way_4_0' ? t('template.four.summary') : t('template.stereo.summary')));
      if (p.template_id === 'four_way_4_0') statusContent.push(this._row('preview_warning', 'template.label', t('template.desc')));
      statusContent.push(this._row('preview_safe', 'status.preview.label', t('status.preview.safe')));
    } else {
      statusContent.push(this._row('status_preview', 'status.preview.label', t('status.preview.empty')));
    }
  }

  const last = this._lastResult();
  if (last) {
    const text = last.ok
      ? t('status.last.ok', { plan_id: last.plan_id, finished: last.finished_utc })
      : t('status.last.failed', { plan_id: last.plan_id, finished: last.finished_utc, message: last.message || last.code || 'error' });
    statusContent.push(this._row('status_last', 'status.last.label', text));
  } else {
    statusContent.push(this._row('status_last', 'status.last.label', t('status.last.empty')));
  }

  const confirmationContent = [];
  if (!backendError) {
    confirmationContent.push(this._row('confirm_state', 'section.confirm.title',
      pendingState === 'ready' ? pendingVerification : pendingState === 'stale' ? t('confirm.stale') : t('confirm.empty')));
    confirmationContent.push({
      id: 'confirm_apply', element: 'switch', label: t('confirm.label'), description: t('confirm.switch'), value: false,
    });
  }
  const page = [
    {
      id: 'language', element: 'section', label: t('section.language.title'), description: t('section.language.desc'),
      content: languageContent,
      onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'languageSave' },
      saveButton: { label: t('language.save'), data: ['ui_lang'] },
    },
    {
      id: 'setup', element: 'section', label: t('section.setup.title'), description: t('section.setup.desc'),
      content: setupContent,
      onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'saveAndPreview' },
      saveButton: { label: t('setup.save'), data: ['card_profile', 'template_id'] },
    },
    {
      id: 'status', element: 'section', label: t('section.status.title'), description: t('section.status.desc'),
      content: statusContent,
    },
    {
      id: 'confirm', element: 'section', label: t('section.confirm.title'), description: t('section.confirm.desc'),
      content: confirmationContent,
      onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'applyConfirmed' },
      saveButton: { label: t('apply.save'), data: ['confirm_apply'] },
    },
  ];
  return {
    // Volumio's native plugin page iterates top-level sections and renders
    // their fields directly.  Do not nest these sections inside an extra
    // wrapper section: the UI would treat each one as an unknown form control.
    page: { label: 'Raspberry DSP Studio' },
    sections: page,
  };
};

DSPStudio.prototype.getUIConfig = function () {
  const done = defer();
  const self = this;
  Promise.resolve().then(function () {
    return self._buildUI();
  }).then(function (config) {
    done.resolve(config);
  }).catch(function (error) {
    self._log('error', `settings UI failed: ${error.message || error}`);
    done.resolve({
      page: { label: 'Raspberry DSP Studio' },
      sections: [{ id: 'dspstudio', element: 'section', label: 'Raspberry DSP Studio',
        content: [{ id: 'ui_error', type: 'text', element: 'text', label: 'Raspberry DSP Studio', description: String(error.message || error) }] }],
    });
  });
  return done.promise;
};

// -------------------------------- lifecycle --------------------------------

DSPStudio.prototype.onStart = function () {
  this._ensureConfig();
  try {
    if (typeof this.commandRouter.addPluginRestEndpoint === 'function') {
      this.commandRouter.addPluginRestEndpoint({
        endpoint: 'dspstudio/status', type: PLUGIN_TYPE, name: PLUGIN_NAME, method: 'restStatus',
      });
    }
  } catch (error) {
    this._log('warning', `REST status registration failed: ${error.message}`);
  }
  return resolved();
};

DSPStudio.prototype.onStop = function () {
  return resolved();
};

module.exports = DSPStudio;
module.exports._test = { DEFAULTS, PLAN_ID, PluginError };
