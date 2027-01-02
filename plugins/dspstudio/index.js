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
const personalUI = require('./personal-ui.js');
const { WorkbenchServer } = require('./workbench-server.js');
const { AudioControl, restartAudioSafely } = require('./audio-control.js');
const { VolumioPlayback } = require('./playback-control.js');
const PluginUpdater = require('./plugin-update/index.js');

let libQ = null;
try {
  libQ = require('kew');
} catch (_) {
  // The packaged plugin ships its own kew dependency.  Source-only unit tests
  // without installed dependencies use native promises.
  libQ = null;
}

const PLUGIN_NAME = 'dspstudio';
const PLUGIN_TYPE = 'audio_interface';
const ROOT = process.env.DSPSTUDIO_ROOT || '/opt/dspstudio-volumio';
// The trusted backend reads its own profiles, templates and binary from ROOT.
// Only active.yml, plans and other live state stay in the user's data root.
// A source checkout that sets DSPSTUDIO_ROOT keeps using one root for both.
const STATE_ROOT = process.env.DSPSTUDIO_STATE_ROOT
  || (process.env.DSPSTUDIO_ROOT ? ROOT : '/home/volumio/dsp-studio');
const PYTHON = process.env.DSPSTUDIO_PYTHON || 'python3';
const BRIDGE = path.join(__dirname, 'backend', 'bridge.py');
const ELEVATED_UNIT = 'dspstudio-apply@.service';
const ELEVATED_RESPONSES = process.env.DSPSTUDIO_ELEVATED_RESPONSES || '/var/lib/dspstudio-volumio/responses';
const PLAN_ID = /^[a-f0-9]{24}$/;
const TEMPLATE_KEYS = {
  stereo_2_1: 'stereo21',
  stereo_2way_4: 'stereo2way',
  stereo_3way_6: 'stereo3way',
  car_personal_6_0: 'personal6',
  stereo_2_0: 'stereo',
  four_way_4_0: 'four',
  car_standard_8ch: 'car',
};
const TEMPLATE_ORDER = [
  'car_personal_6_0', 'stereo_2_0', 'four_way_4_0', 'car_standard_8ch',
  'stereo_2_1', 'stereo_2way_4', 'stereo_3way_6',
];
const TEMPLATE_ROUTES = {
  stereo: [{ id: '1_2', label: 'route.outputs', labelParams: { numbers: '1–2' }, text: 'summary' }],
  stereo21: ['1', '2', '3'],
  stereo2way: ['1', '2', '3', '4'],
  stereo3way: ['1', '2', '3', '4', '5', '6'],
  four: ['12', '34', '56', '78'],
  car: ['12', '34', '56', '78'],
  personal6: ['1', '2', '3', '4', '5', '6', '7', '8'],
};
const ACCEPTANCE_PROFILE = /acceptance[- ]only|acceptance variant|used to exercise/i;
const OUTPUT_QUALITY_DEFAULTS = { output_rate: 'auto', output_format: 'auto', resampler_profile: 'Balanced' };
const OUTPUT_RATES = ['auto', '44100', '48000', '96000', '192000'];
const OUTPUT_FORMATS = ['auto', 'S16_LE', 'S24_3_LE', 'S32_LE'];
const RESAMPLER_PROFILES = ['Balanced', 'Accurate', 'Fast'];
const DEFAULTS = {
  schema: 'dspstudio.volumio.settings.v1',
  ui_lang: 'en',
  card_profile: '',
  template_id: 'stereo_2_0',
  confirm_apply: false,
  workbench_pin: '0000',
  pin_initialized: false,
  pin_mode: 'manual',
  show_native_advanced: false,
  output_rate: 'auto',
  output_format: 'auto',
  resampler_profile: 'Balanced',
};

function PluginError(code, message) {
  this.name = 'PluginError';
  this.code = code;
  this.message = message || code;
  this.stack = new Error(this.message).stack;
}
PluginError.prototype = Object.create(Error.prototype);
PluginError.prototype.constructor = PluginError;

function elevatedRequest(args) {
  const list = Array.isArray(args) ? args : [];
  function argument(name) {
    const at = list.indexOf(name);
    return at >= 0 && at + 1 < list.length ? list[at + 1] : null;
  }
  function checked(value, pattern) {
    return typeof value === 'string' && pattern.test(value);
  }
  const nonce = crypto.randomBytes(16).toString('hex');
  const rate = argument('--output-rate');
  const format = argument('--output-format');
  const resampler = argument('--resampler-profile');
  const quality = [rate, format, resampler];
  const validQuality = OUTPUT_RATES.includes(rate) && OUTPUT_FORMATS.includes(format) && RESAMPLER_PROFILES.includes(resampler);
  if (list[0] === 'apply') {
    const profile = argument('--profile');
    const template = argument('--template');
    if (validQuality && checked(profile, /^[a-z0-9][a-z0-9._-]*$/) && checked(template, /^[a-z0-9][a-z0-9_]*$/)) {
      return { instance: ['apply', profile, template, ...quality, nonce].join(':'), nonce };
    }
  } else if (list[0] === 'scheme-apply') {
    const profile = argument('--profile');
    const schemeId = argument('--scheme-id');
    const revision = argument('--revision');
    // Workbench previews freeze an expected fingerprint; the legacy built-in
    // apply flow names the same value --fingerprint. Keep each command's
    // exact flag contract rather than silently accepting either spelling.
    const fingerprint = list[0] === 'scheme-apply'
      ? argument('--expected-fingerprint') : argument('--fingerprint');
    if (validQuality && checked(profile, /^[a-z0-9][a-z0-9._-]*$/) && checked(schemeId, /^sch_[a-z0-9]+$/)
      && checked(revision, /^[1-9][0-9]*$/) && checked(fingerprint, /^[a-f0-9]{64}$/)) {
      return {
        instance: ['scheme-apply', schemeId, revision, fingerprint, profile, ...quality, nonce].join(':'),
        nonce,
      };
    }
  }
  throw new PluginError('NEEDS_ROOT', 'the privileged helper only accepts a prepared, validated apply request');
}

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

function uiReply(promise) {
  // Volumio's websocket callMethod reads promise.message and promise.payload
  // synchronously. A bare native Promise makes it emit an event literally
  // named "null". Keep the native Promise (so awaiting the returned value
  // still yields the action result), but give that legacy bridge a real,
  // private event name. Visible UI refreshes still travel through pushUiConfig.
  if (promise && typeof promise.then === 'function') {
    promise.message = 'dspstudioResult';
    promise.payload = null;
  }
  return promise;
}

function DSPStudio(context) {
  this.context = context;
  this.commandRouter = context.coreCommand;
  this.logger = context.logger || console;
  this._applying = false;
  this._configReady = false;
  this.config = {};
  personalUI.init(this, {
    root: ROOT, stateRoot: STATE_ROOT, templateKeys: TEMPLATE_KEYS, templateOrder: TEMPLATE_ORDER,
  });
  // Listener is started in onStart.  Constructing the controller here keeps
  // the native section usable and makes the page address discoverable.
  this._audioControl = new AudioControl();
  this._playback = new VolumioPlayback();
  this._workbench = new WorkbenchServer(this, { root: ROOT, stateRoot: STATE_ROOT, audioControl: this._audioControl });
  this._lastCheckedVersion = '';
  this._updater = PluginUpdater.createUpdater({
    repo: 'RAV62/volumio',
    repoPath: 'plugins/dspstudio',
    branch: 'main',
    fallbackMaster: false,
    root: __dirname,
    logger: {
      info: (message) => this._log('info', `updater: ${message}`),
      warn: (message) => this._log('warning', `updater: ${message}`),
      error: (message) => this._log('error', `updater: ${message}`),
    },
    runInstall: true,
    restart: true,
    restartDelay: 5000,
  });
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
  const rawPin = String(this.config.workbench_pin == null ? '' : this.config.workbench_pin);
  this.config.workbench_pin = /^\d{4}$/.test(rawPin) ? rawPin : DEFAULTS.workbench_pin;
  // Existing installations with a personal PIN keep working. The factory PIN
  // never counts as configured, so it cannot unlock the LAN Workbench.
  this.config.pin_initialized = data.pin_initialized === true
    || (data.pin_initialized === undefined && this.config.workbench_pin !== DEFAULTS.workbench_pin);
  this.config.pin_mode = data.pin_mode === 'auto' ? 'auto' : 'manual';
  this.config.show_native_advanced = data.show_native_advanced === true;
  this.config.output_rate = OUTPUT_RATES.includes(data.output_rate) ? data.output_rate : OUTPUT_QUALITY_DEFAULTS.output_rate;
  this.config.output_format = OUTPUT_FORMATS.includes(data.output_format) ? data.output_format : OUTPUT_QUALITY_DEFAULTS.output_format;
  this.config.resampler_profile = RESAMPLER_PROFILES.includes(data.resampler_profile)
    ? data.resampler_profile : OUTPUT_QUALITY_DEFAULTS.resampler_profile;
  this.config.template_id = typeof this.config.template_id === 'string' ? this.config.template_id : DEFAULTS.template_id;
  this.config.card_profile = typeof this.config.card_profile === 'string' ? this.config.card_profile : '';
  this._configReady = true;
};

DSPStudio.prototype._lang = function () {
  this._ensureConfig();
  return this.config.ui_lang === 'ru' ? 'ru' : 'en';
};

DSPStudio.prototype._workbenchPin = function () {
  this._ensureConfig();
  return this.config.workbench_pin;
};

DSPStudio.prototype._workbenchPinReady = function () {
  this._ensureConfig();
  return this.config.pin_initialized === true;
};

DSPStudio.prototype._outputQuality = function () {
  this._ensureConfig();
  return {
    output_rate: this.config.output_rate,
    output_format: this.config.output_format,
    resampler_profile: this.config.resampler_profile,
  };
};

DSPStudio.prototype._qualityArgs = function (quality) {
  const value = quality || this._outputQuality();
  return [
    '--output-rate', value.output_rate, '--output-format', value.output_format,
    '--resampler-profile', value.resampler_profile,
  ];
};

DSPStudio.prototype._dict = function () {
  const lang = this._lang();
  const file = path.join(__dirname, 'i18n', `strings_${lang}.json`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

DSPStudio.prototype._pluginVersion = function () {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '—';
  } catch (_) {
    return '—';
  }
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
  if (Object.prototype.hasOwnProperty.call(dict, key)) return this._t(key, error.details || {});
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
    return this._runElevated(args, settings);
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
    // Personal schemes travel as JSON on stdin, never as command-line text.
    // The bridge enforces the same 256 KiB limit at its end of the pipe.
    child.stdin.on('error', function () {
      // A bridge that rejects malformed input may close the pipe early.  Its
      // JSON refusal and exit code are reported by the close handler.
    });
    child.stdin.end(settings.input === undefined ? undefined : JSON.stringify(settings.input));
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

DSPStudio.prototype._runElevated = async function (args, settings) {
  const request = elevatedRequest(args);
  const timeoutMs = settings.timeoutMs || 120000;
  const run = (file, argv) => this._runElevatedCommand(file, argv, timeoutMs);
  // systemd owns the root process now.  sudo only starts the fixed template;
  // the helper writes its bounded JSON reply to a root-owned response spool.
  const escaped = await run('systemd-escape', ['--', request.instance]);
  const instance = escaped.stdout.trim();
  // systemd-escape writes hyphens as the literal four-character escape
  // "\x2d" (for example apply:u7\x2dprime\x2dsuper:stereo_2_0:<nonce>).
  // Accept that representation, but no slash, whitespace or other escape.
  // The value is passed as one argv item directly to systemctl, never a shell.
  if (escaped.code !== 0 || !/^(?:[a-zA-Z0-9:._-]|\\x2d)+$/.test(instance)) {
    const detail = (escaped.stderr || escaped.stdout || '').trim().slice(-500);
    throw new PluginError('BACKEND_IO_ERROR', detail || 'systemd-escape failed');
  }
  const unit = ELEVATED_UNIT.replace('@.service', `@${instance}.service`);
  const started = await run('sudo', ['-n', '/bin/systemctl', 'start', unit]);

  let text = null;
  const responseFile = path.join(ELEVATED_RESPONSES, `${request.nonce}.json`);
  try {
    const info = await fs.promises.stat(responseFile);
    if (info.isFile() && info.size <= 4 * 1024 * 1024) {
      text = await fs.promises.readFile(responseFile, 'utf8');
    }
  } catch (_) {
    text = null;
  }
  if (text === null) {
    const detail = (started.stderr || started.stdout || '').trim().split(/\r?\n/).slice(-2).join(' ');
    const permission = /password is required|a terminal is required|not allowed to execute/i.test(detail);
    throw new PluginError(permission ? 'NEEDS_ROOT' : 'BACKEND_IO_ERROR',
      detail || (started.code === 0 ? 'privileged helper returned no result' : 'privileged helper did not produce a result'));
  }
  let parsed;
  try {
    parsed = JSON.parse(text.trim());
  } catch (_) {
    throw new PluginError('BACKEND_IO_ERROR', 'privileged helper returned an invalid result');
  }
  if (parsed && parsed.ok === false) {
    const info = parsed.error || {};
    const error = new PluginError(info.code || 'UNKNOWN', info.message || 'backend refused the request');
    if (info.details) error.details = info.details;
    if (info.rolled_back || parsed.rolled_back) error.rolled_back = true;
    throw error;
  }
  if (started.code !== 0) {
    throw new PluginError('BACKEND_IO_ERROR', `privileged helper exited with code ${started.code}`);
  }
  return parsed;
};

DSPStudio.prototype._runElevatedCommand = function (file, argv, timeoutMs) {
  return new Promise(function (resolve, reject) {
    let child;
    try {
      child = spawn(file, argv, { cwd: ROOT, shell: false, windowsHide: true });
    } catch (error) {
      reject(new PluginError('BACKEND_IO_ERROR', error.message));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(function () {
      if (settled) return;
      try {
        child.kill('SIGTERM');
      } catch (_) {}
    }, timeoutMs);
    child.stdout.on('data', function (chunk) {
      if (stdout.length < 65536) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', function (chunk) {
      if (stderr.length < 262144) stderr += chunk.toString('utf8');
    });
    child.on('error', function (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new PluginError('BACKEND_IO_ERROR', error.message));
    });
    child.on('close', function (code, signal) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
};

DSPStudio.prototype.restStatus = function () {
  return this._runBridge(['catalog', '--root', ROOT, '--state-root', STATE_ROOT]).catch(function (error) {
    return { ok: false, error: { code: error.code || 'UNKNOWN', message: error.message } };
  });
};

// ----------------------------- preview and plan ----------------------------

DSPStudio.prototype._usableProfiles = function (catalog) {
  const available = (catalog.profiles || []).filter(function (item) { return item.available; });
  let usable = available.filter(function (item) { return !ACCEPTANCE_PROFILE.test(String(item.description || '')); });
  // An unusual installation may contain only a commissioning profile. In
  // that case it is better to show it than to hide the only working card.
  if (!usable.length) usable = available;
  const seen = {};
  return usable.filter(function (item) {
    const key = `${item.card_id || item.id}|${item.device}|${item.channels}`;
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  });
};

DSPStudio.prototype._availableSelection = function (catalog, profile, template) {
  const profiles = this._usableProfiles(catalog);
  const templates = (catalog.templates || []).filter(function (item) {
    return item.available;
  });
  const chosenProfile = profiles.find(function (item) { return item.id === profile; });
  if (!chosenProfile) throw new PluginError('INVALID_REQUEST', profile ? 'selected card profile is unavailable' : 'no available card profile selected');
  const chosenTemplate = templates.find(function (item) { return item.id === template; });
  if (!chosenTemplate) throw new PluginError('INVALID_REQUEST', 'selected template is unavailable');
  const needed = Number(chosenTemplate.channels_needed || 2);
  if (needed > Number(chosenProfile.channels || 0)) {
    throw new PluginError('TEMPLATE_CHANNELS_UNSUPPORTED',
      `The selected template needs ${needed} outputs, but this playback device has only ${chosenProfile.channels}. Choose a smaller template for this card.`);
  }
};

DSPStudio.prototype._createPreview = async function (profile, template) {
  const catalog = await this._runBridge(['catalog', '--root', ROOT, '--state-root', STATE_ROOT]);
  this._availableSelection(catalog, profile, template);
  const quality = this._outputQuality();
  const preview = await this._runBridge(['preview', '--root', ROOT, '--state-root', STATE_ROOT, '--profile', profile, '--template', template, ...this._qualityArgs(quality)]);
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
    output_quality: quality,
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
      'preview', '--root', ROOT, '--state-root', STATE_ROOT, '--profile', plan.profile_id, '--template', plan.template_id,
      ...this._qualityArgs(this._outputQuality()),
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

DSPStudio.prototype.workbenchPinSave = async function (payload) {
  this._ensureConfig();
  const requestedMode = this._value(payload, 'pin_mode');
  const mode = requestedMode === undefined || requestedMode === null || requestedMode === ''
    ? this.config.pin_mode : String(requestedMode);
  if (mode !== 'manual' && mode !== 'auto') {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: this._t('error.INVALID_REQUEST') } };
  }
  const raw = this._value(payload, 'workbench_pin');
  const supplied = (typeof raw === 'string' || typeof raw === 'number') ? String(raw).trim() : '';
  const pin = mode === 'auto' ? String(crypto.randomInt(1000, 10000)) : supplied;
  if (!/^\d{4}$/.test(pin) || pin === DEFAULTS.workbench_pin) {
    this._notify('toast.pinInvalid', 'error');
    return { ok: false, error: { code: 'INVALID_REQUEST', message: this._t('error.INVALID_WORKBENCH_PIN_STRONG') } };
  }
  this.config.workbench_pin = pin;
  this.config.pin_mode = mode;
  this.config.pin_initialized = true;
  this._saveConfig();
  // Replacing the password also ends pages already signed in with the old one.
  this._workbench.invalidateSessions();
  this._notify('toast.pinSaved', 'success');
  this._pushUI();
  return { ok: true, pin_set: true, pin_mode: mode };
};

DSPStudio.prototype.outputQualitySave = async function (payload) {
  this._ensureConfig();
  const rate = this._value(payload, 'output_rate');
  const format = this._value(payload, 'output_format');
  const resampler = this._value(payload, 'resampler_profile');
  if (!OUTPUT_RATES.includes(rate) || !OUTPUT_FORMATS.includes(format) || !RESAMPLER_PROFILES.includes(resampler)) {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: this._t('error.INVALID_REQUEST') } };
  }
  this.config.output_rate = rate;
  this.config.output_format = format;
  this.config.resampler_profile = resampler;
  this._saveConfig();
  // Pending reviews freeze their quality snapshot. Keeping their ids would
  // invite a confirmation of the old setting, so force a fresh preview.
  this._workbench._dropPlans(function () { return true; });
  try {
    fs.unlinkSync(this.pendingFile);
  } catch (_) {
    // No pending native preview: there is nothing to invalidate.
  }
  this._notify('toast.qualitySaved', 'success');
  this._pushUI();
  return { ok: true, output_quality: this._outputQuality() };
};

DSPStudio.prototype.advancedSave = async function (payload) {
  this._ensureConfig();
  this.config.show_native_advanced = this._truthy(this._value(payload, 'show_native_advanced'));
  this._saveConfig();
  this._pushUI();
  return { ok: true, show_native_advanced: this.config.show_native_advanced };
};

DSPStudio.prototype.saveAndPreview = async function (payload) {
  this._ensureConfig();
  try {
    if (this._applying) throw new PluginError('APPLY_BUSY', 'apply in progress');
    const catalog = await this._runBridge(['catalog', '--root', ROOT, '--state-root', STATE_ROOT]);
    const usable = this._usableProfiles(catalog);
    let profile = String(this._value(payload, 'card_profile') || '');
    // With one connected card the form shows a read-only, auto-detected line
    // instead of a device selector. Its value therefore comes from the same
    // catalog used to render that line, never from a guess or a saved id.
    if (!profile && usable.length === 1) profile = usable[0].id;
    if (!profile) throw new PluginError('INVALID_REQUEST', 'no available card profile selected');
    const template = String(this._value(payload, 'template_id') || '');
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
      '--state-root', STATE_ROOT, ...this._qualityArgs(plan.output_quality || this._outputQuality()),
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

DSPStudio.prototype._row = function (id, labelKey, description, labelParams) {
  return { id, type: 'text', element: 'text', label: this._t(labelKey, labelParams), description: String(description || '') };
};

DSPStudio.prototype._updateButton = function (id, label, method) {
  return {
    id, element: 'button', type: 'button', label,
    onClick: { type: 'plugin', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method },
  };
};

// ------------------------------ setup guide --------------------------------

DSPStudio.prototype._guideSection = function () {
  const t = this._t.bind(this);
  return {
    id: 'guide', element: 'section', label: t('section.guide.title'), description: t('section.guide.desc'),
    content: [
      this._row('guide_connect', 'guide.connect.title', t('guide.connect.text')),
      this._row('guide_open', 'guide.open.title', t('guide.open.text')),
      this._row('guide_apply', 'guide.apply.title', t('guide.apply.text')),
    ],
  };
};

// ----------------------- language and updates section ----------------------

DSPStudio.prototype._updatesSection = function () {
  const t = this._t.bind(this);
  const localVersion = this._pluginVersion();
  const description = this._lastCheckedVersion
    ? t('section.update.descChecked', { installed: localVersion, remote: this._lastCheckedVersion })
    : t('section.update.desc', { installed: localVersion });
  return {
    id: 'update', element: 'section', label: t('section.update.title'), description,
    content: [
      {
        id: 'ui_lang', element: 'select', label: t('language.label'),
        value: { value: this._lang(), label: t('lang.name') },
        options: [
          { value: 'en', label: 'English' },
          { value: 'ru', label: 'Русский' },
        ],
      },
      this._updateButton('btn_check_update', t('update.check'), 'checkForUpdate'),
      this._updateButton('btn_update_plugin', t('update.install'), 'updatePlugin'),
    ],
    onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'languageSave' },
    saveButton: { label: t('language.save'), data: ['ui_lang'] },
  };
};

DSPStudio.prototype._templateKey = function (templateId) {
  return Object.prototype.hasOwnProperty.call(TEMPLATE_KEYS, templateId) ? TEMPLATE_KEYS[templateId] : null;
};

DSPStudio.prototype._templateTitle = function (templateId) {
  const key = this._templateKey(templateId);
  return key ? this._t(`template.${key}.title`) : templateId;
};

// --------------------------- workbench section ------------------------------

DSPStudio.prototype._workbenchSection = function () {
  const t = this._t.bind(this);
  const info = this._workbench.info();
  const content = [];
  if (info.running) {
    content.push(this._row('workbench_url', 'workbench.url.label', info.primaryUrl));
    content.push({
      id: 'workbench_open', element: 'button', type: 'button', label: t('workbench.open'),
      onClick: { type: 'openUrl', url: info.primaryUrl },
    });
    content.push(this._row('workbench_lan', 'workbench.url.desc', info.urls.join('  ·  ')));
  } else {
    content.push(this._row('workbench_stopped', 'workbench.stopped.label', t('workbench.stopped.desc', {
      port: info.port,
    })));
  }
  content.push(this._updateButton('btn_play_pause', t('audio.playPause'), 'togglePlayback'));
  content.push(this._updateButton('btn_restart_audio', t('audio.restart'), 'restartAudio'));
  content.push({
    id: 'pin_mode', element: 'select', label: t('workbench.pin.modeLabel'), description: t('workbench.pin.modeDesc'),
    value: { value: this.config.pin_mode, label: t(`workbench.pin.mode_${this.config.pin_mode}`) },
    options: [
      { value: 'manual', label: t('workbench.pin.mode_manual') },
      { value: 'auto', label: t('workbench.pin.mode_auto') },
    ],
  });
  content.push({
    id: 'workbench_pin', element: 'input', type: 'password', label: t('workbench.pin.label'),
    description: info.pinReady ? t('workbench.pin.desc', { pin: info.pin }) : t('workbench.pin.notSet'),
    value: info.pin,
    // Volumio's pluginAttributes directive expects a list of single-attribute
    // objects; a plain object makes its .forEach fail and breaks the input.
    attributes: [
      { inputmode: 'numeric' }, { maxlength: 4 }, { autocomplete: 'off' },
    ],
  });
  return {
    id: 'workbench', element: 'section', label: t('section.workbench.title'),
    description: t('section.workbench.desc'), content,
    onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'workbenchPinSave' },
    saveButton: { label: t('workbench.pin.save'), data: ['pin_mode', 'workbench_pin'] },
  };
};

DSPStudio.prototype._outputQualitySection = function () {
  const t = this._t.bind(this);
  const quality = this._outputQuality();
  const select = (id, labelKey, descKey, options) => ({
    id, element: 'select', label: t(labelKey), description: t(descKey),
    value: { value: quality[id], label: options.find(function (item) { return item.value === quality[id]; }).label },
    options,
  });
  return {
    id: 'output_quality', element: 'section', label: t('section.quality.title'),
    description: t('section.quality.desc'),
    content: [
      select('output_rate', 'quality.rate.label', 'quality.rate.desc', [
        { value: 'auto', label: t('quality.auto') }, { value: '44100', label: '44.1 kHz' },
        { value: '48000', label: '48 kHz' }, { value: '96000', label: '96 kHz' }, { value: '192000', label: '192 kHz' },
      ]),
      select('output_format', 'quality.format.label', 'quality.format.desc', [
        { value: 'auto', label: t('quality.auto') }, { value: 'S16_LE', label: 'S16_LE · 16-bit' },
        { value: 'S24_3_LE', label: 'S24_3_LE · 24-bit' }, { value: 'S32_LE', label: 'S32_LE · 32-bit' },
      ]),
      select('resampler_profile', 'quality.resampler.label', 'quality.resampler.desc', [
        { value: 'Balanced', label: t('quality.resampler.balanced') },
        { value: 'Accurate', label: t('quality.resampler.accurate') }, { value: 'Fast', label: t('quality.resampler.fast') },
      ]),
    ],
    onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'outputQualitySave' },
    saveButton: { label: t('quality.save'), data: ['output_rate', 'output_format', 'resampler_profile'] },
  };
};

DSPStudio.prototype._advancedSection = function () {
  const t = this._t.bind(this);
  return {
    id: 'advanced_ui', element: 'section', label: t('section.advanced.title'), description: t('section.advanced.desc'),
    content: [{
      id: 'show_native_advanced', element: 'switch', label: t('advanced.show.label'),
      description: t('advanced.show.desc'), value: this.config.show_native_advanced,
    }],
    onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'advancedSave' },
    saveButton: { label: t('advanced.show.save'), data: ['show_native_advanced'] },
  };
};

DSPStudio.prototype._routeRows = function (templateId) {
  const key = this._templateKey(templateId);
  if (!key || !TEMPLATE_ROUTES[key]) return [];
  const self = this;
  return TEMPLATE_ROUTES[key].map(function (entry) {
    if (typeof entry === 'string') {
      if (entry.length === 2) {
        return self._row(`preview_route_${entry}`, 'route.outputs', self._t(`template.${key}.out${entry}`), {
          numbers: `${entry[0]}–${entry[1]}`,
        });
      }
      return self._row(`preview_route_${entry}`, 'route.output', self._t(`template.${key}.out${entry}`), { number: entry });
    }
    return self._row(`preview_route_${entry.id}`, entry.label, self._t(`template.${key}.${entry.text}`), entry.labelParams);
  });
};

DSPStudio.prototype._buildUI = async function () {
  this._ensureConfig();
  const t = this._t.bind(this);
  let catalog = null;
  let backendError = null;
  try {
    catalog = await this._runBridge(['catalog', '--root', ROOT, '--state-root', STATE_ROOT]);
  } catch (error) {
    backendError = error;
  }

  const setupContent = [];
  const statusContent = [];
  const confirmationContent = [];
  const diagnosticsContent = [];
  let usable = [];
  let templates = [];
  let selectedProfile = '';
  let selectedTemplate = this.config.template_id;
  let profileChoiceRequired = false;
  let pending = null;

  if (backendError) {
    const unavailable = t('status.unavailable', { message: this._errorText(backendError) });
    setupContent.push(this._row('setup_error', 'status.error.label', unavailable));
    statusContent.push(this._row('status_error', 'status.error.label', unavailable));
    confirmationContent.push(this._row('confirm_state', 'confirm.state.label', unavailable));
  } else {
    usable = this._usableProfiles(catalog);
    templates = (catalog.templates || []).filter(function (item) { return item.available; }).slice().sort(function (a, b) {
      const ai = TEMPLATE_ORDER.indexOf(a.id);
      const bi = TEMPLATE_ORDER.indexOf(b.id);
      const ar = ai === -1 ? TEMPLATE_ORDER.length : ai;
      const br = bi === -1 ? TEMPLATE_ORDER.length : bi;
      return ar - br || String(a.id).localeCompare(String(b.id));
    });
    selectedProfile = usable.some(function (p) { return p.id === this.config.card_profile; }, this)
      ? this.config.card_profile : (usable[0] ? usable[0].id : '');
    const selectedProfileInfo = usable.find(function (p) { return p.id === selectedProfile; }, this);
    const fittingTemplates = templates.filter(function (item) {
      return Number(item.channels_needed || 2) <= Number(selectedProfileInfo && selectedProfileInfo.channels || 0);
    });
    if (!fittingTemplates.some(function (p) { return p.id === selectedTemplate; })) {
      // Never fall through to a commissioned starter merely because the
      // saved template disappeared; keep the safe stereo baseline when present.
      selectedTemplate = fittingTemplates.some(function (p) { return p.id === 'stereo_2_0'; })
        ? 'stereo_2_0' : (fittingTemplates[0] ? fittingTemplates[0].id : '');
    }

    if (usable.length === 1) {
      const card = usable[0];
      setupContent.push(this._row('output_device', 'profile.label', t('profile.detected', {
        card: card.card_id || card.id, channels: card.channels,
      })));
    } else {
      profileChoiceRequired = true;
      const profileOptions = usable.map(function (item) {
        return { value: item.id, label: t('profile.option', { card: item.card_id || item.id, channels: item.channels }) };
      });
      if (!profileOptions.length) profileOptions.push({ value: '', label: t('status.hardware.none') });
      const profileValue = profileOptions.find(function (item) { return item.value === selectedProfile; }) || profileOptions[0];
      setupContent.push({
        id: 'card_profile', element: 'select', label: t('profile.label'), description: t('profile.desc'),
        value: { value: selectedProfile, label: profileValue.label },
        options: profileOptions,
      });
    }
    const templateOptions = fittingTemplates.map(function (item) {
      const key = TEMPLATE_KEYS[item.id];
      return { value: item.id, label: key ? t(`template.${key}.title`) : (item.title || item.id) };
    });
    if (!templateOptions.length) templateOptions.push({ value: '', label: t('template.none') });
    const templateValue = templateOptions.find(function (item) { return item.value === selectedTemplate; }) || templateOptions[0];
    setupContent.push({
      id: 'template_id', element: 'select', label: t('template.label'), description: t('template.desc'),
      value: { value: selectedTemplate, label: templateValue.label },
      options: templateOptions,
    });

    const service = catalog.service || {};
    const active = catalog.active || {};
    const activeMatrix = String(active.matrix || '').replace(/\.json$/i, '');
    const activeTemplate = active.exists ? templates.find(function (item) {
      return String(item.matrix || '').replace(/\.json$/i, '') === activeMatrix && activeMatrix !== '';
    }) : null;
    const activeName = activeTemplate ? this._templateTitle(activeTemplate.id) : '';
    const running = !service.error && service.active_state === 'active';
    let currentText;
    if (running) {
      currentText = activeName ? t('status.current.known', { name: activeName })
        : (active.exists ? t('status.current.unknown') : t('status.current.none'));
    } else {
      currentText = activeName ? t('status.current.stopped', { name: activeName }) : t('status.current.stoppedUnknown');
    }
    statusContent.push(this._row('status_current', 'status.current.label', currentText));

    pending = this._pending();
    let pendingState = 'empty';
    let pendingText = '';
    let confirmText = '';
    if (pending) {
      const p = pending.plan;
      const allowed = usable.some(function (item) { return item.id === p.profile_id; })
        && templates.some(function (item) { return item.id === p.template_id; });
      if (!allowed) {
        pendingState = 'stale';
        pendingText = t('status.plan.stale');
        confirmText = t('confirm.stale');
      } else {
        try {
          await this._verify(pending.plan, pending.candidateFile);
          pendingState = 'ready';
          pendingText = t('status.plan.ready', { name: this._templateTitle(p.template_id) });
          confirmText = t('confirm.ready');
        } catch (error) {
          if (error.code === 'BACKEND_IO_ERROR' || error.code === 'NEEDS_ROOT') {
            pendingState = 'unavailable';
            pendingText = t('status.plan.unavailable', { message: this._errorText(error) });
            confirmText = pendingText;
          } else {
            pendingState = 'stale';
            pendingText = t('status.plan.stale');
            confirmText = t('confirm.stale');
          }
        }
      }
      const chosen = p.selected || {};
      diagnosticsContent.push(this._row('status_preview', 'status.preview.label', t('status.preview.value', {
        template: p.template_id,
        profile: p.profile_id,
        rate: chosen.rate == null ? '—' : chosen.rate,
        format: chosen.format || '—',
        basis: p.preview_basis || '—',
        fingerprint: p.fingerprint || '—',
      })));
    } else {
      pendingText = t('status.plan.empty');
      confirmText = t('confirm.empty');
    }
    statusContent.push(this._row('status_plan', 'status.plan.label', pendingText));
    if (pending && pendingState === 'ready') {
      const key = this._templateKey(pending.plan.template_id);
      if (key) {
        Array.prototype.push.apply(statusContent, this._routeRows(pending.plan.template_id));
        if (Object.prototype.hasOwnProperty.call(this._dict(), `template.${key}.about`)) {
          statusContent.push(this._row('preview_about', 'status.about.label', t(`template.${key}.about`)));
        }
      }
    }

    confirmationContent.push(this._row('confirm_state', 'confirm.state.label', confirmText));
    confirmationContent.push({
      id: 'confirm_apply', element: 'switch', label: t('confirm.label'), description: t('confirm.switch'), value: false,
    });

    diagnosticsContent.push(this._row('status_service', 'status.service.label',
      service.error ? service.error : `${service.active_state || '?'}/${service.sub_state || '?'} · PID ${service.main_pid || '—'} · restarts ${service.restarts == null ? '—' : service.restarts}`));
    let activeText;
    if (!active.exists) activeText = t('status.active.none');
    else {
      activeText = t('status.active.value', {
        matrix: active.matrix || '—',
        dsp: active.dsp_profile || 'none',
        rate: active.rate == null ? '—' : active.rate,
        format: active.format || '—',
        hash: active.sha256 || '—',
      });
    }
    diagnosticsContent.push(this._row('status_active', 'status.active.label', activeText));
    const current = usable.find(function (item) { return item.id === selectedProfile; });
    diagnosticsContent.push(this._row('status_hardware', 'status.hardware.label', current
      ? t('status.hardware.value', {
        card_id: current.card_id || '?',
        device: current.device,
        channels: current.channels,
        state: current.runtime ? current.runtime.state : '?',
      })
      : t('status.hardware.none')));
  }

  const last = this._lastResult();
  if (last) {
    const text = last.ok
      ? t('status.last.ok', { plan_id: last.plan_id, finished: last.finished_utc })
      : t('status.last.failed', { plan_id: last.plan_id, finished: last.finished_utc, message: last.message || last.code || 'error' });
    diagnosticsContent.push(this._row('status_last', 'status.last.label', text));
  } else {
    diagnosticsContent.push(this._row('status_last', 'status.last.label', t('status.last.empty')));
  }

  const personalSections = await personalUI.buildSections(this);
  const page = [
    this._guideSection(),
    this._updatesSection(),
    this._workbenchSection(),
    this._outputQualitySection(),
    {
      id: 'setup', element: 'section', label: t('section.setup.title'), description: t('section.setup.desc'),
      content: setupContent,
      onSave: { type: 'controller', endpoint: `${PLUGIN_TYPE}/${PLUGIN_NAME}`, method: 'saveAndPreview' },
      saveButton: { label: t('setup.save'), data: profileChoiceRequired ? ['card_profile', 'template_id'] : ['template_id'] },
    },
    ...(this.config.show_native_advanced ? personalSections : []),
    this._advancedSection(),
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
    {
      id: 'diagnostics', element: 'section', label: t('section.diagnostics.title'), description: t('section.diagnostics.desc'),
      content: diagnosticsContent,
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
  this._updater.startAutoCheck();
  try {
    if (typeof this.commandRouter.addPluginRestEndpoint === 'function') {
      this.commandRouter.addPluginRestEndpoint({
        endpoint: 'dspstudio/status', type: PLUGIN_TYPE, name: PLUGIN_NAME, method: 'restStatus',
      });
    }
  } catch (error) {
    this._log('warning', `REST status registration failed: ${error.message}`);
  }
  // Node's test runner sets NODE_TEST_CONTEXT; existing unit tests call
  // onStart to inspect endpoint registration and must not open a real port.
  if (!process.env.NODE_TEST_CONTEXT && process.env.DSPSTUDIO_WORKBENCH_DISABLED !== '1') {
    this._workbench.start().catch((error) => {
      this._log('warning', `Workbench page did not start on port ${this._workbench.port}: ${error.message}`);
    });
  }
  return resolved();
};

DSPStudio.prototype.onStop = function () {
  this._updater.stopAutoCheck();
  if (this._workbench) {
    this._workbench.stop().catch((error) => {
      this._log('warning', `Workbench listener stop: ${error.message || error}`);
    });
  }
  return resolved();
};

// --------------------------------- updates ---------------------------------

DSPStudio.prototype.checkForUpdate = function () {
  const self = this;
  const done = defer();
  self._updater.checkForUpdate(function (error, info) {
    if (error) {
      self._log('error', `update check failed: ${error.message || error}`);
      self._notify('toast.updateCheckFailed', 'error', { message: error.message || error });
      done.resolve({ ok: false, error: String(error.message || error) });
      return;
    }
    const localVersion = self._pluginVersion();
    const remoteVersion = String((info && (info.remoteVersion || info.version)) || '');
    const cmp = self._updater.compareVersions(remoteVersion, localVersion);
    if (cmp === null) {
      self._log('error', `update check returned invalid versions: remote="${remoteVersion}" local="${localVersion}"`);
      self._notify('toast.updateVersionInvalid', 'error', { version: remoteVersion || '—', localVersion });
      done.resolve({ ok: false, code: 'UPDATE_VERSION_INVALID', remoteVersion, localVersion });
      return;
    }
    self._lastCheckedVersion = remoteVersion;
    if (cmp > 0) {
      self._notify('toast.updateAvailable', 'success', { version: remoteVersion, localVersion });
    } else if (cmp === 0) {
      self._notify('toast.updateCurrent', 'success', { version: remoteVersion, localVersion });
    } else {
      self._notify('toast.updateLocalNewer', 'success', { version: remoteVersion, localVersion });
    }
    self._pushUI();
    done.resolve({ ok: true, localVersion, remoteVersion, updateAvailable: cmp > 0 });
  });
  return done.promise;
};

DSPStudio.prototype.restartAudio = async function () {
  const self = this;
  const workbench = self._workbench;
  if (workbench && workbench._busy) {
    const error = { code: 'WORKBENCH_BUSY', message: 'another operation is in progress' };
    self._notify('toast.restartAudioFailed', 'error', { message: self._errorText(error) });
    return { ok: false, error };
  }
  // The native page and the Workbench share one engine and one playback
  // queue. Hold the Workbench operation lock so an apply or test cannot run
  // in the middle of the pause -> restart -> resume sequence.
  if (workbench) workbench._busy = true;
  try {
    const runtime = workbench && workbench.runtime ? workbench.runtime : null;
    const result = await restartAudioSafely({
      audioControl: self._audioControl,
      playback: self._playback,
      runtime,
      restartReconnectMs: workbench ? workbench.restartReconnectMs : 0,
      log: (level, message) => self._log(level, `audio restart: ${message}`),
    });
    const response = Object.assign({ ok: true, action: 'restartAudio' }, result);
    if (runtime && !result.runtime_connected) {
      self._notify('toast.restartAudioReconnect', 'warning');
    } else if (result.playback_paused && !result.playback_resumed) {
      self._notify('toast.restartAudioPlaybackPaused', 'warning');
    } else {
      self._notify('toast.restartAudioDone', 'success');
    }
    return response;
  } catch (error) {
    const message = self._errorText(error);
    self._log('error', `audio restart failed: ${error.code || 'UNKNOWN'}: ${error.message || error}`);
    self._notify('toast.restartAudioFailed', 'error', { message });
    return { ok: false, error: { code: error.code || 'UNKNOWN', message } };
  } finally {
    if (workbench) workbench._busy = false;
  }
};

DSPStudio.prototype.togglePlayback = function () {
  const self = this;
  return self._playback.toggle().then(function (state) {
    self._notify(state && state.playing ? 'toast.playbackPlaying' : 'toast.playbackPaused', 'success');
    return { ok: true, status: state.status, playing: state.playing };
  }).catch(function (error) {
    const message = self._errorText(error);
    self._log('error', `playback toggle failed: ${error.code || 'UNKNOWN'}: ${error.message || error}`);
    self._notify('toast.playbackFailed', 'error', { message });
    return { ok: false, error: { code: error.code || 'UNKNOWN', message } };
  });
};

DSPStudio.prototype.updatePlugin = function () {
  const self = this;
  const done = defer();
  self._updater.update(function (error, result) {
    if (error) {
      self._log('error', `plugin update failed: ${error.message || error}`);
      self._notify('toast.updateFailed', 'error', { message: error.message || error });
      done.resolve({ ok: false, error: String(error.message || error) });
      return;
    }
    if (!result || !result.updated) {
      const localVersion = self._pluginVersion();
      self._notify('toast.updateCurrentFiles', 'success', { version: localVersion });
      done.resolve({ ok: true, updated: false, version: localVersion });
      return;
    }
    const version = String(result.version || '');
    self._lastCheckedVersion = version;
    self._notify('toast.updateInstalled', 'success', { version });
    self._pushUI();
    done.resolve({ ok: true, updated: true, version, restartScheduled: !!result.restartScheduled });
  });
  return done.promise;
};

// ------------------------ personal scheme controller -----------------------

DSPStudio.prototype.openMyScheme = function (payload) {
  return personalUI.openScheme(this, payload);
};

DSPStudio.prototype.createMyScheme = function (payload) {
  return personalUI.createScheme(this, payload);
};

DSPStudio.prototype.saveMyMeta = function (payload) {
  return personalUI.saveMeta(this, payload);
};

for (let i = 1; i <= 8; i += 1) {
  DSPStudio.prototype[`saveMyOutput${i}`] = function (payload) {
    return personalUI.saveCard(this, i, payload);
  };
}

DSPStudio.prototype.applyMyScheme = function (payload) {
  return personalUI.applyPersonal(this, payload);
};

// These are the actions invoked by Volumio's settings UI through callMethod.
// Wrap them here so every action, including future personal-card outputs,
// follows the same response contract without changing its resolved result.
[
  'languageSave', 'workbenchPinSave', 'saveAndPreview', 'applyConfirmed', 'openMyScheme', 'createMyScheme',
  'saveMyMeta', 'saveMyOutput1', 'saveMyOutput2', 'saveMyOutput3', 'saveMyOutput4',
  'saveMyOutput5', 'saveMyOutput6', 'saveMyOutput7', 'saveMyOutput8', 'applyMyScheme',
  'checkForUpdate', 'updatePlugin', 'restartAudio', 'togglePlayback',
].forEach(function (name) {
  const action = DSPStudio.prototype[name];
  DSPStudio.prototype[name] = function (payload) {
    return uiReply(action.call(this, payload));
  };
});

module.exports = DSPStudio;
module.exports._test = { DEFAULTS, PLAN_ID, PluginError, elevatedRequest };
