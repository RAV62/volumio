'use strict';

// Personal schemes are stored by the Python backend and rendered there as well.
// This controller only edits a JSON document and asks for a read-only preview.
// It deliberately has no code path to the verified-template apply operation.

const RANGE_KINDS = ['full', 'lowpass', 'highpass', 'bandpass'];
const SOURCES = ['', 'L', 'R', 'sum'];

function dataRoot() {
  return process.env.DSPSTUDIO_DATA_ROOT || '/home/volumio/dsp-studio-data';
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function localError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function init(plugin, options) {
  const settings = options || {};
  plugin._personal = {
    root: settings.root,
    stateRoot: settings.stateRoot || settings.root,
    templateKeys: settings.templateKeys || {},
    templateOrder: settings.templateOrder || [],
    channelLimit: 0,
    templateChannels: {},
    loaded: false,
    list: [],
    listError: null,
    schemeId: null,
    revision: null,
    scheme: null,
    savedAt: null,
    preview: null,
    previewError: null,
    omittedFilters: [],
    busy: false,
    baseChoice: '',
    history: [],
    historyError: null,
    lastApply: null,
  };
}

function state(plugin) {
  return plugin._personal;
}

function plain(value) {
  return value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'value')
    ? value.value : value;
}

function text(value, fallback) {
  const v = plain(value);
  return v === undefined || v === null ? (fallback === undefined ? '' : fallback) : String(v);
}

function bridgeArgs(plugin, command, extra) {
  return [command, '--root', state(plugin).root, '--data-root', dataRoot()].concat(extra || []);
}

function historyRoot() {
  return process.env.DSPSTUDIO_HISTORY_ROOT || '/var/lib/dspstudio-volumio/history';
}

function schemes(plugin, command, extra, input) {
  const options = input === undefined ? undefined : { input };
  return plugin._runBridge(bridgeArgs(plugin, command, extra), options);
}

function errorText(plugin, error) {
  return plugin._errorText(error);
}

function failure(plugin, error) {
  return { ok: false, error: { code: error && error.code ? error.code : 'UNKNOWN', message: errorText(plugin, error) } };
}

function notifyError(plugin, error) {
  plugin._notify('my.toast.failed', 'error', { message: errorText(plugin, error) });
}

async function refreshList(plugin) {
  const st = state(plugin);
  try {
    const payload = await schemes(plugin, 'schemes');
    st.list = Array.isArray(payload && payload.schemes) ? payload.schemes : [];
    st.listError = null;
  } catch (error) {
    st.list = [];
    st.listError = error;
  }
}

async function refreshHistory(plugin) {
  const st = state(plugin);
  try {
    const payload = await schemes(plugin, 'scheme-history', ['--history-root', historyRoot()]);
    st.history = Array.isArray(payload && payload.attempts) ? payload.attempts : [];
    st.historyError = null;
  } catch (error) {
    st.history = [];
    st.historyError = error;
  }
}

function acceptView(plugin, view, keepOmitted) {
  const st = state(plugin);
  if (!view || !view.id || !view.revision || !view.revision.scheme) {
    throw localError('BACKEND_IO_ERROR', 'the schemes backend returned an incomplete scheme');
  }
  st.loaded = true;
  st.schemeId = view.id;
  st.revision = view.revision.revision;
  st.savedAt = view.revision.created_at || null;
  st.scheme = clone(view.revision.scheme);
  if (!keepOmitted) st.omittedFilters = [];
}

async function playbackContext(plugin, current) {
  const catalog = await plugin._runBridge(['catalog', '--root', stRoot(plugin), '--state-root', state(plugin).stateRoot]);
  const usable = plugin._usableProfiles(catalog);
  if (!usable.length) throw localError('CARD_NOT_FOUND', 'no connected playback card is available for the preview');
  const configured = String(plugin.config && plugin.config.card_profile || '');
  let profile;
  if (current) {
    profile = usable.find(function (item) { return item.id === current; });
    if (!profile) throw localError('CARD_NOT_FOUND', 'selected card profile is unavailable');
  } else {
    profile = usable.find(function (item) { return item.id === configured; }) || usable[0];
  }
  const channels = Number(profile && profile.channels);
  if (!Number.isInteger(channels) || channels < 1) {
    throw localError('CARD_CHANNELS_UNKNOWN', 'the selected playback card did not report a valid output channel count');
  }
  return { catalog, profile, channels };
}

async function pickPreviewProfile(plugin, current) {
  return (await playbackContext(plugin, current)).profile;
}

function requiredChannels(scheme) {
  const outputs = scheme && Array.isArray(scheme.outputs) ? scheme.outputs : [];
  return Math.max(0, ...outputs.filter(function (item) { return item && item.enabled; })
    .map(function (item) { return Number(item.output) || 1; }));
}

function requireSchemeFits(scheme, available) {
  const needed = requiredChannels(scheme);
  if (needed > available) {
    throw localError('SCHEME_CHANNELS_UNSUPPORTED',
      `This scheme needs output ${needed}, but the selected playback card has only ${available} channels. Choose a smaller template or disable outputs above channel ${available}.`);
  }
}

async function choosePreviewProfile(plugin, current) {
  return (await pickPreviewProfile(plugin, current)).id;
}

function stRoot(plugin) {
  return state(plugin).root;
}

async function requestPreview(plugin, profile) {
  const st = state(plugin);
  if (!st.schemeId || !st.revision) throw localError('NO_PERSONAL_SCHEME', 'open a personal scheme first');
  const chosen = await choosePreviewProfile(plugin, profile);
  return schemes(plugin, 'scheme-preview', [
    '--state-root', st.stateRoot,
    '--profile', chosen,
    '--scheme-id', st.schemeId,
    '--revision', String(st.revision),
    ...(typeof plugin._qualityArgs === 'function' ? plugin._qualityArgs() : []),
  ]);
}

async function tryPreview(plugin) {
  const st = state(plugin);
  try {
    const result = await requestPreview(plugin, null);
    st.preview = result;
    st.previewError = null;
    return true;
  } catch (error) {
    st.preview = null;
    st.previewError = error;
    plugin._log('warning', `personal scheme preview failed: ${error.message || error}`);
    return false;
  }
}

function savingResult(plugin, st, previewOk, saved) {
  return {
    ok: true,
    saved: true,
    preview: previewOk,
    scheme_id: st.schemeId,
    revision: st.revision,
    current_revision: saved.current_revision,
  };
}

function notifySaved(plugin, previewOk) {
  plugin._notify(previewOk ? 'my.toast.saved' : 'my.toast.savedNoPreview', previewOk ? 'success' : 'info');
}

async function openScheme(plugin, payload) {
  const st = state(plugin);
  const id = text(plugin._value(payload, 'my_open_id')).trim();
  if (!id) {
    plugin._notify('my.toast.noSelection', 'info');
    return { ok: false, error: { code: 'NO_PERSONAL_SCHEME', message: plugin._t('my.toast.noSelection') } };
  }
  if (st.busy) return failure(plugin, localError('MY_SCHEME_BUSY'));
  st.busy = true;
  try {
    const { channels } = await playbackContext(plugin, null);
    const view = await schemes(plugin, 'scheme-get', ['--scheme-id', id]);
    requireSchemeFits(view && view.revision && view.revision.scheme, channels);
    acceptView(plugin, view, false);
    const previewOk = await tryPreview(plugin);
    await refreshList(plugin);
    plugin._notify(previewOk ? 'my.toast.opened' : 'my.toast.openedNoPreview', previewOk ? 'success' : 'info');
    plugin._pushUI();
    return { ok: true, opened: true, scheme_id: st.schemeId, revision: st.revision, preview: previewOk };
  } catch (error) {
    notifyError(plugin, error);
    return failure(plugin, error);
  } finally {
    st.busy = false;
  }
}

async function createScheme(plugin, payload) {
  const st = state(plugin);
  let base = text(plugin._value(payload, 'my_base_id'), st.baseChoice || 'stereo_2_0').trim();
  const known = Object.prototype.hasOwnProperty.call(st.templateKeys, base);
  if (!known) {
    plugin._notify('my.toast.noSelection', 'info');
    return { ok: false, error: { code: 'INVALID_REQUEST', message: plugin._t('my.toast.noSelection') } };
  }
  if (st.busy) return failure(plugin, localError('MY_SCHEME_BUSY'));
  st.busy = true;
  st.baseChoice = base;
  try {
    const { catalog, profile, channels } = await playbackContext(plugin, null);
    st.channelLimit = channels;
    const template = (catalog.templates || []).find(function (item) { return item.id === base && item.available; });
    if (!template) throw localError('INVALID_REQUEST', 'unavailable starting scheme');
    const needed = Number(template.channels_needed);
    if (!Number.isInteger(needed) || needed < 1) {
      throw localError('TEMPLATE_CHANNELS_UNKNOWN', 'the backend did not report the outputs needed by this starting scheme');
    }
    if (needed > channels) {
      const error = localError('TEMPLATE_CHANNELS_UNSUPPORTED',
        `This starting point needs ${needed} outputs, but the selected playback device has only ${channels} channels. Choose a smaller template for this card.`);
      plugin._notify('my.toast.failed', 'error', { message: errorText(plugin, error) });
      return failure(plugin, error);
    }
    const draft = await schemes(plugin, 'scheme-draft', ['--template', base, '--channels', String(channels)]);
    const scheme = clone(draft.scheme);
    scheme.name = plugin._t('my.defaultName');
    scheme.note = draft.omitted_filters && draft.omitted_filters.length ? plugin._t('my.omittedNote') : '';
    const saved = await schemes(plugin, 'scheme-create', [], scheme);
    acceptView(plugin, saved, true);
    st.omittedFilters = Array.isArray(draft.omitted_filters) ? draft.omitted_filters : [];
    st.preview = null;
    st.previewError = null;
    const previewOk = await tryPreview(plugin);
    await refreshList(plugin);
    notifySaved(plugin, previewOk);
    plugin._pushUI();
    return savingResult(plugin, st, previewOk, saved);
  } catch (error) {
    notifyError(plugin, error);
    return failure(plugin, error);
  } finally {
    st.busy = false;
  }
}

function parseNumber(value, fallback) {
  const v = plain(value);
  if (v === undefined || v === null || v === '') return Number(fallback);
  if (typeof v === 'number') return v;
  const normalized = String(v).trim().replace(',', '.');
  return normalized === '' ? Number(fallback) : Number(normalized);
}

function requiredNumber(plugin, value, field) {
  const number = parseNumber(value, NaN);
  if (!Number.isFinite(number)) throw localError('MY_SCHEME_INVALID_NUMBER', `${field}: ${plugin._t('my.invalidNumber')}`);
  return number;
}

function fallbackField(plugin, payload, key, fallback) {
  const value = plugin._value(payload, key);
  return value === undefined ? fallback : plain(value);
}

function rangePatch(plugin, payload, index, existing) {
  const prefix = `my_out_${index}_`;
  const raw = text(fallbackField(plugin, payload, `${prefix}range_kind`, existing.range.kind)).trim();
  const kind = RANGE_KINDS.indexOf(raw) === -1 ? existing.range.kind : raw;
  const lowRaw = fallbackField(plugin, payload, `${prefix}low_hz`, existing.range.low_hz);
  const highRaw = fallbackField(plugin, payload, `${prefix}high_hz`, existing.range.high_hz);
  const range = { kind };
  if (kind === 'highpass' || kind === 'bandpass') range.low_hz = requiredNumber(plugin, lowRaw, 'low_hz');
  if (kind === 'lowpass' || kind === 'bandpass') range.high_hz = requiredNumber(plugin, highRaw, 'high_hz');
  // The native Volumio settings form edits the old cutoff fields only.  Keep
  // the newer family/order choices when one of its saves follows a Workbench
  // edit; otherwise a single gain change would silently reset the crossover.
  const previousRange = existing.range && typeof existing.range === 'object' ? existing.range : {};
  for (const edge of ['low', 'high']) {
    if (!(`${edge}_hz` in range)) continue;
    const typeKey = `${edge}_type`;
    const orderKey = `${edge}_order`;
    range[typeKey] = text(fallbackField(plugin, payload, `${prefix}${typeKey}`, previousRange[typeKey] || 'linkwitz_riley')).trim();
    range[orderKey] = requiredNumber(plugin, fallbackField(plugin, payload, `${prefix}${orderKey}`, previousRange[orderKey] === undefined ? 4 : previousRange[orderKey]), orderKey);
  }
  return range;
}

function outputPatch(plugin, payload, index) {
  const existing = state(plugin).scheme.outputs[index - 1];
  const prefix = `my_out_${index}_`;
  const enabledRaw = fallbackField(plugin, payload, `${prefix}enabled`, existing.enabled);
  const enabled = plugin._truthy(enabledRaw);
  const sourceRaw = text(fallbackField(plugin, payload, `${prefix}source`, existing.source));
  const source = sourceRaw === '' ? null : sourceRaw;
  const patch = {
    output: index,
    enabled,
    name: text(fallbackField(plugin, payload, `${prefix}name`, existing.name)).trim(),
    source: enabled ? source : null,
    range: rangePatch(plugin, payload, index, existing),
    gain_db: requiredNumber(plugin, fallbackField(plugin, payload, `${prefix}gain_db`, existing.gain_db), 'gain_db'),
    delay_ms: requiredNumber(plugin, fallbackField(plugin, payload, `${prefix}delay_ms`, existing.delay_ms), 'delay_ms'),
    inverted: plugin._truthy(fallbackField(plugin, payload, `${prefix}inverted`, existing.inverted)),
    eq: Array.isArray(existing.eq) ? clone(existing.eq) : [],
    compressor: existing.compressor && typeof existing.compressor === 'object' ? clone(existing.compressor) : null,
  };
  return patch;
}

async function persist(plugin, candidate) {
  const st = state(plugin);
  st.busy = true;
  try {
    const { channels } = await playbackContext(plugin, null);
    st.channelLimit = channels;
    requireSchemeFits(candidate, channels);
    const saved = await schemes(plugin, 'scheme-update', [
      '--scheme-id', st.schemeId,
      '--expected-revision', String(st.revision),
    ], candidate);
    acceptView(plugin, saved, true);
    return saved;
  } finally {
    st.busy = false;
  }
}

async function afterSave(plugin, saved) {
  const previewOk = await tryPreview(plugin);
  await refreshList(plugin);
  notifySaved(plugin, previewOk);
  plugin._pushUI();
  return savingResult(plugin, state(plugin), previewOk, saved);
}

async function saveMeta(plugin, payload) {
  const st = state(plugin);
  if (!st.loaded || st.busy) return failure(plugin, localError('MY_SCHEME_BUSY'));
  const candidate = clone(st.scheme);
  candidate.name = text(plugin._value(payload, 'my_meta_name'), candidate.name);
  candidate.note = text(plugin._value(payload, 'my_meta_note'), candidate.note);
  try {
    const saved = await persist(plugin, candidate);
    return await afterSave(plugin, saved);
  } catch (error) {
    notifyError(plugin, error);
    return failure(plugin, error);
  }
}

async function saveCard(plugin, index, payload) {
  const st = state(plugin);
  if (!st.loaded || st.busy || !Number.isInteger(index) || index < 1 || index > st.channelLimit) {
    return failure(plugin, localError('MY_SCHEME_BUSY'));
  }
  let candidate;
  try {
    candidate = clone(st.scheme);
    candidate.outputs[index - 1] = outputPatch(plugin, payload, index);
  } catch (error) {
    notifyError(plugin, error);
    return failure(plugin, error);
  }
  try {
    const saved = await persist(plugin, candidate);
    return await afterSave(plugin, saved);
  } catch (error) {
    notifyError(plugin, error);
    return failure(plugin, error);
  }
}

async function applyPersonal(plugin, payload) {
  const st = state(plugin);
  if (!st.loaded || st.busy) return failure(plugin, localError('MY_SCHEME_BUSY'));
  if (!st.preview) {
    const error = localError('NO_PENDING_PREVIEW', plugin._t('my.apply.noPlan'));
    plugin._notify('my.toast.applyFailed', 'error', { message: errorText(plugin, error) });
    return failure(plugin, error);
  }
  if (!plugin._truthy(plugin._value(payload, 'my_confirm_apply'))) {
    const error = localError('CONFIRMATION_REQUIRED', plugin._t('my.apply.confirmationRequired'));
    plugin._notify('my.toast.applyFailed', 'error', { message: errorText(plugin, error) });
    return failure(plugin, error);
  }
  const plan = st.preview;
  st.busy = true;
  try {
    // The confirmation is deliberately not persisted. Every switch needs a new
    // click, and the helper re-prepares the plan as root before touching audio.
    const result = await plugin._runBridge([
      'scheme-apply', '--root', st.root, '--state-root', st.stateRoot,
      '--profile', plan.profile_id,
      '--scheme-id', plan.scheme_id,
      '--revision', String(plan.revision),
      '--expected-fingerprint', plan.fingerprint,
      ...(typeof plugin._qualityArgs === 'function' ? plugin._qualityArgs(plan.output_quality) : []),
    ], { elevated: true, timeoutMs: 120000 });
    if (!result || result.ok !== true || result.verified_live !== true) {
      throw localError('UNKNOWN', 'backend returned without verified live state');
    }
    st.lastApply = { ok: true, history: result.history || null };
    await tryPreview(plugin);
    await refreshHistory(plugin);
    plugin._notify('my.toast.applied', 'success');
    plugin._pushUI();
    return { ok: true, verified_live: true, scheme_id: plan.scheme_id, revision: plan.revision };
  } catch (error) {
    st.lastApply = { ok: false, error: { code: error.code || 'UNKNOWN', message: errorText(plugin, error) } };
    plugin._log('error', `personal apply failed: ${error.code || ''} ${error.message || error}`);
    await tryPreview(plugin);
    await refreshHistory(plugin);
    plugin._notify('my.toast.applyFailed', 'error', { message: errorText(plugin, error) });
    plugin._pushUI();
    return failure(plugin, error);
  } finally {
    st.busy = false;
  }
}

function readOnly(plugin, id, label, description) {
  return { id, type: 'text', element: 'text', label, description: String(description || '') };
}

function inputRow(plugin, id, label, description, value) {
  return { id, element: 'input', type: 'text', label, description: String(description || ''), value };
}

function switchRow(plugin, id, label, description, value) {
  return { id, element: 'switch', type: 'switch', label, description: String(description || ''), value: Boolean(value) };
}

function selectRow(plugin, id, label, description, value, options) {
  const selected = options.find(function (item) { return item.value === value; }) || options[0];
  return {
    id, element: 'select', type: 'select', label, description: String(description || ''),
    value: { value: selected.value, label: selected.label }, options,
  };
}

function numberValue(value) {
  return value === null || value === undefined ? '' : String(value);
}

function section(plugin, id, label, description, content, method, data, buttonKey) {
  const result = { id, element: 'section', label, description, content };
  if (method) {
    result.onSave = { type: 'controller', endpoint: 'audio_interface/dspstudio', method };
    result.saveButton = { label: plugin._t(buttonKey), data };
  }
  return result;
}

function baseOptions(plugin) {
  const st = state(plugin);
  return st.templateOrder.filter(function (id) {
    return Object.prototype.hasOwnProperty.call(st.templateKeys, id)
      && Number(st.templateChannels[id]) >= 1 && Number(st.templateChannels[id]) <= st.channelLimit;
  }).map(function (id) {
    return { value: id, label: plugin._t(`template.${st.templateKeys[id]}.title`) };
  });
}

function formatNumber(plugin, value, digits, fixed) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return String(value);
  let text = value.toFixed(digits === undefined ? 2 : digits);
  if (!fixed) text = text.replace(/\.?0+$/, '');
  return plugin._lang() === 'ru' ? text.replace('.', ',').replace('-', '−') : text;
}

function mhz(plugin, value) {
  return formatNumber(plugin, value, 2);
}

function describeOutput(plugin, output, number) {
  const name = output.name.trim();
  if (!output.enabled) return plugin._t('my.preview.disabled', { name });
  let range;
  if (output.range.kind === 'lowpass') range = plugin._t('my.preview.lowpass', { high: mhz(plugin, output.range.high_hz) });
  else if (output.range.kind === 'highpass') range = plugin._t('my.preview.highpass', { low: mhz(plugin, output.range.low_hz) });
  else if (output.range.kind === 'bandpass') range = plugin._t('my.preview.bandpass', { low: mhz(plugin, output.range.low_hz), high: mhz(plugin, output.range.high_hz) });
  else range = plugin._t('my.preview.full');
  return plugin._t('my.preview.sentence', {
    source: plugin._t(`my.source.${output.source}`),
    range,
    gain: formatNumber(plugin, output.gain_db, 2),
    delay: formatNumber(plugin, output.delay_ms, 3),
    polarity: plugin._t(output.inverted ? 'my.preview.inverted' : 'my.preview.normal'),
  });
}

function previewSections(plugin) {
  const st = state(plugin);
  if (!st.loaded) return [];
  const scheme = st.scheme;
  const content = [];
  if (st.previewError) {
    content.push(readOnly(plugin, 'my_preview_error', plugin._t('my.preview.errorLabel'), errorText(plugin, st.previewError)));
  } else if (st.preview) {
    const p = st.preview;
    const rate = p.selected && p.selected.rate ? `${p.selected.rate} Hz, ${p.selected.format}` : '';
    content.push(readOnly(plugin, 'my_preview_status', plugin._t('my.preview.statusLabel'), plugin._t('my.preview.status', {
      name: scheme.name, revision: typeof p.revision === 'number' ? p.revision : st.revision, card: p.card && p.card.card_id, rate,
    })));
    const active = scheme.outputs.map(function (o, i) { return o.enabled ? i + 1 : null; }).filter(function (v) { return v !== null; });
    content.push(readOnly(plugin, 'my_preview_overview', plugin._t('my.preview.overviewLabel'), plugin._t('my.preview.overview', {
      count: active.length, total: scheme.outputs.length, outputs: active.length ? active.join(', ') : plugin._t('my.preview.none'),
    })));
    scheme.outputs.forEach(function (output, index) {
      content.push(readOnly(plugin, `my_preview_out_${index + 1}`,
        plugin._t('my.preview.outputLabel', { number: index + 1, name: output.name }),
        describeOutput(plugin, output, index + 1)));
    });
  } else {
    content.push(readOnly(plugin, 'my_preview_pending', plugin._t('my.preview.pendingLabel'), plugin._t('my.preview.pending')));
  }
  const sections = [section(plugin, 'my_preview', plugin._t('my.preview.title'), plugin._t('my.preview.desc'), content)];

  const applyContent = [];
  if (st.preview) {
    const p = st.preview;
    const rate = p.selected && p.selected.rate ? `${p.selected.rate} Hz, ${p.selected.format}` : '';
    applyContent.push(readOnly(plugin, 'my_apply_plan', plugin._t('my.apply.planLabel'), plugin._t('my.apply.plan', {
      name: scheme.name, revision: p.revision, card: p.card && p.card.card_id, rate,
    })));
  } else {
    applyContent.push(readOnly(plugin, 'my_apply_no_plan', plugin._t('my.apply.planLabel'), plugin._t('my.apply.noPlan')));
  }
  applyContent.push(readOnly(plugin, 'my_apply_warning', plugin._t('my.apply.warningLabel'), plugin._t('my.apply.warning')));
  if (st.lastApply) {
    const textValue = st.lastApply.ok && st.lastApply.history
      ? plugin._t('my.apply.success', { name: st.lastApply.history.scheme_name, revision: st.lastApply.history.revision })
      : plugin._t('my.apply.failed', { code: st.lastApply.error.code, message: st.lastApply.error.message });
    applyContent.push(readOnly(plugin, 'my_apply_last', plugin._t('my.apply.resultLabel'), textValue));
  }
  applyContent.push(switchRow(plugin, 'my_confirm_apply', plugin._t('my.apply.confirmLabel'), plugin._t('my.apply.confirmDesc'), false));
  sections.push(section(plugin, 'my_apply', plugin._t('my.apply.title'), plugin._t('my.apply.desc'), applyContent,
    'applyMyScheme', ['my_confirm_apply'], 'my.apply.button'));

  const historyContent = [];
  if (st.historyError) {
    historyContent.push(readOnly(plugin, 'my_history_error', plugin._t('my.history.errorLabel'), errorText(plugin, st.historyError)));
  } else if (!st.history.length) {
    historyContent.push(readOnly(plugin, 'my_history_empty', plugin._t('my.history.emptyLabel'), plugin._t('my.history.empty')));
  } else {
    st.history.slice(0, 10).forEach(function (item, index) {
      const previousItem = item.previous_scheme;
      const previous = previousItem
        ? plugin._t('my.history.previous', { name: previousItem.scheme_name || previousItem.scheme_id, revision: previousItem.revision })
        : plugin._t('my.history.previousUnknown');
      const result = item.ok
        ? plugin._t('my.history.success')
        : plugin._t('my.history.failed', { code: item.error && item.error.code ? item.error.code : 'UNKNOWN' });
      const when = String(item.timestamp_utc || '').replace('T', ' ').replace(/Z$/, '');
      historyContent.push(readOnly(plugin, `my_history_${index + 1}`,
        plugin._t('my.history.entryLabel', { time: when }),
        plugin._t('my.history.entry', { name: item.scheme_name || item.scheme_id, revision: item.revision, result, previous })));
    });
  }
  sections.push(section(plugin, 'my_history', plugin._t('my.history.title'), plugin._t('my.history.desc'), historyContent));
  return sections;
}

function omittedDescription(plugin, omitted) {
  const parts = omitted.map(function (item) {
    return plugin._t('my.omittedItem', {
      output: item.output, freq: mhz(plugin, item.freq_hz), gain: formatNumber(plugin, item.gain_db, 1, true),
    });
  });
  return plugin._t('my.omittedText', { items: parts.join('; ') });
}

function editorSections(plugin) {
  const st = state(plugin);
  if (!st.loaded) return [];
  const scheme = st.scheme;
  const sections = [];
  const metaContent = [
    readOnly(plugin, 'my_editor_state', plugin._t('my.editor.stateLabel'), plugin._t('my.editor.state', {
      name: scheme.name, revision: st.revision,
    })),
  ];
  if (st.omittedFilters.length) {
    metaContent.push(readOnly(plugin, 'my_omitted', plugin._t('my.omittedTitle'), omittedDescription(plugin, st.omittedFilters)));
  }
  metaContent.push(inputRow(plugin, 'my_meta_name', plugin._t('my.meta.nameLabel'), plugin._t('my.meta.nameDesc'), scheme.name));
  metaContent.push(inputRow(plugin, 'my_meta_note', plugin._t('my.meta.noteLabel'), plugin._t('my.meta.noteDesc'), scheme.note || ''));
  sections.push(section(plugin, 'my_meta', plugin._t('my.meta.title'), plugin._t('my.meta.desc'),
    metaContent, 'saveMyMeta', ['my_meta_name', 'my_meta_note'], 'my.meta.save'));

  const rangeOptions = RANGE_KINDS.map(function (kind) { return { value: kind, label: plugin._t(`my.range.${kind}`) }; });
  const sourceOptions = SOURCES.map(function (source) { return { value: source, label: plugin._t(`my.source.${source || 'none'}`) }; });
  scheme.outputs.forEach(function (output, index) {
    const i = index + 1;
    if (i > st.channelLimit) return;
    const p = `my_out_${i}_`;
    const content = [
      switchRow(plugin, `${p}enabled`, plugin._t('my.card.enabled'), plugin._t('my.card.enabledDesc'), output.enabled),
      inputRow(plugin, `${p}name`, plugin._t('my.card.name'), plugin._t('my.card.nameDesc'), output.name),
      selectRow(plugin, `${p}source`, plugin._t('my.card.source'), plugin._t('my.card.sourceDesc'), output.source || '', sourceOptions),
      selectRow(plugin, `${p}range_kind`, plugin._t('my.card.range'), plugin._t('my.card.rangeDesc'), output.range.kind, rangeOptions),
      inputRow(plugin, `${p}low_hz`, plugin._t('my.card.low'), plugin._t('my.card.lowDesc'), numberValue(output.range.low_hz)),
      inputRow(plugin, `${p}high_hz`, plugin._t('my.card.high'), plugin._t('my.card.highDesc'), numberValue(output.range.high_hz)),
      inputRow(plugin, `${p}gain_db`, plugin._t('my.card.gain'), plugin._t('my.card.gainDesc'), numberValue(output.gain_db)),
      inputRow(plugin, `${p}delay_ms`, plugin._t('my.card.delay'), plugin._t('my.card.delayDesc'), numberValue(output.delay_ms)),
      switchRow(plugin, `${p}inverted`, plugin._t('my.card.inverted'), plugin._t('my.card.invertedDesc'), output.inverted),
    ];
    const fields = ['enabled', 'name', 'source', 'range_kind', 'low_hz', 'high_hz', 'gain_db', 'delay_ms', 'inverted'].map(function (k) { return p + k; });
    sections.push(section(plugin, `my_out_${i}`, plugin._t('my.card.title', { number: i, name: output.name }),
      plugin._t('my.card.desc'), content, `saveMyOutput${i}`, fields, 'my.card.save'));
  });
  return sections;
}

async function buildSections(plugin) {
  const st = state(plugin);
  try {
    const { catalog, channels } = await playbackContext(plugin, null);
    st.channelLimit = channels;
    st.templateChannels = {};
    (catalog.templates || []).forEach(function (item) {
      if (item.available) st.templateChannels[item.id] = Number(item.channels_needed);
    });
  } catch (_) {
    st.channelLimit = 0;
    st.templateChannels = {};
  }
  await refreshList(plugin);
  await refreshHistory(plugin);
  const saved = st.list.filter(function (item) {
    const enabled = Array.isArray(item.enabled_outputs) ? item.enabled_outputs : [];
    const needed = enabled.length ? Math.max.apply(null, enabled.map(function (number) { return Number(number) || 1; })) : 0;
    return Number.isInteger(st.channelLimit) && st.channelLimit > 0 && needed <= st.channelLimit;
  });
  const openOptions = saved.map(function (item) {
    return { value: item.id, label: plugin._t('my.open.option', {
      name: item.name, outputs: item.enabled_outputs && item.enabled_outputs.length ? item.enabled_outputs.join(', ') : '—',
      revision: item.current_revision,
    }) };
  });
  if (!openOptions.length) openOptions.push({ value: '', label: plugin._t(st.listError ? 'my.open.errorOption' : 'my.open.none') });
  const openId = saved.some(function (item) { return item.id === st.schemeId; }) ? st.schemeId : '';
  const openContent = [];
  if (st.listError) {
    openContent.push(readOnly(plugin, 'my_list_error', plugin._t('my.open.errorLabel'), errorText(plugin, st.listError)));
  }
  openContent.push(selectRow(plugin, 'my_open_id', plugin._t('my.open.selectLabel'), plugin._t('my.open.selectDesc'), openId, openOptions));
  if (saved.length < st.list.length) {
    openContent.push(readOnly(plugin, 'my_open_hidden', plugin._t('my.open.hiddenLabel'), plugin._t('my.open.hidden', {
      count: st.list.length - saved.length, available: st.channelLimit,
    })));
  }
  if (st.loaded) {
    openContent.push(readOnly(plugin, 'my_open_state', plugin._t('my.editor.stateLabel'), plugin._t('my.editor.state', {
      name: st.scheme.name, revision: st.revision,
    })));
  } else {
    openContent.push(readOnly(plugin, 'my_open_state', plugin._t('my.open.stateLabel'), plugin._t('my.open.noState')));
  }
  const base = baseOptions(plugin);
  if (!st.baseChoice && base.length) st.baseChoice = base.some(function (item) { return item.value === 'stereo_2_0'; }) ? 'stereo_2_0' : base[0].value;
  if (!base.length) base.push({ value: '', label: plugin._t('my.open.none') });
  if (!base.some(function (item) { return item.value === st.baseChoice; })) st.baseChoice = base[0].value;
  const baseContent = [
    selectRow(plugin, 'my_base_id', plugin._t('my.new.baseLabel'), plugin._t('my.new.baseDesc'), st.baseChoice || 'stereo_2_0', base),
    readOnly(plugin, 'my_new_about', plugin._t('my.new.aboutLabel'), plugin._t('my.new.about')),
  ];
  return [
    section(plugin, 'my_open', plugin._t('my.open.title'), plugin._t('my.open.desc'), openContent,
      'openMyScheme', ['my_open_id'], 'my.open.button'),
    section(plugin, 'my_new', plugin._t('my.new.title'), plugin._t('my.new.desc'), baseContent,
      'createMyScheme', ['my_base_id'], 'my.new.button'),
  ].concat(editorSections(plugin), previewSections(plugin));
}

module.exports = {
  init,
  buildSections,
  openScheme,
  createScheme,
  saveMeta,
  saveCard,
  applyPersonal,
};
