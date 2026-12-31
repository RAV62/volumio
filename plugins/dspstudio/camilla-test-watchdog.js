'use strict';

// This is intentionally a separate OS process.  While a signal test is live,
// its CamillaDSP configuration differs from active.yml for a couple of seconds.
// If the plugin crashes or its event loop stalls, closing stdin or the hard
// deadline still brings that process here to put the original configuration back.
// It only ever writes the exact configuration it was handed, and only while the
// currently active configuration is still the exact test configuration.

const { CamillaChannel } = require('./camilla-ws.js');

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

function canonical(raw) {
  try { return stable(typeof raw === 'string' ? JSON.parse(raw) : raw); } catch (_) { return ''; }
}

// CamillaDSP returns a normalized config (filling optional fields with null)
// after applying it.  Before the parent confirms the normalized test config,
// recognize it as our provisional config only if every expected value is
// present; extra default fields are exactly what CamillaDSP adds.
function covers(expected, actual) {
  if (expected === null) return actual === null;
  if (Array.isArray(expected)) return Array.isArray(actual) && expected.length === actual.length
    && expected.every((value, index) => covers(value, actual[index]));
  if (expected && typeof expected === 'object') return actual && typeof actual === 'object'
    && !Array.isArray(actual) && Object.keys(expected).every((key) => Object.prototype.hasOwnProperty.call(actual, key) && covers(expected[key], actual[key]));
  return expected === actual;
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function send(message) {
  return new Promise((resolve) => {
    try { process.stdout.write(JSON.stringify(message) + '\n', () => resolve()); } catch (_) { resolve(); }
  });
}

async function restore(job) {
  const originalRaw = canonical(job.original);
  if (!originalRaw) return { code: 'invalid-input', message: 'watchdog received no valid configuration' };
  let expectedTest;
  try { expectedTest = JSON.parse(job.test); } catch (_) { return { code: 'invalid-input', message: 'watchdog received no valid test configuration' }; }
  let last = '';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (attempt) await sleep(250);
    const channel = new CamillaChannel({ socketOptions: { host: job.host || '127.0.0.1', port: Number(job.port) || 1234 }, commandTimeoutMs: 1300 });
    try {
      let raw = await channel.command('GetConfigJson');
      let current = canonical(raw);
      if (current === originalRaw) return { code: 'already-original' };
      if (!covers(expectedTest, JSON.parse(raw))) return { code: 'changed-externally', message: 'active configuration was changed by another client; not overwriting it' };
      await channel.command('SetConfigJson', job.original);
      // SetConfigJson is acknowledged when queued.  Confirm the active copy,
      // not merely the acknowledgement, before allowing the test state to end.
      for (let check = 0; check < 12; check += 1) {
        await sleep(100);
        raw = await channel.command('GetConfigJson');
        if (canonical(raw) === originalRaw) return { code: 'restored' };
      }
      last = 'active configuration did not return to the original after SetConfigJson';
    } catch (error) {
      last = String((error && error.message) || error);
    } finally {
      try { channel.close(); } catch (_) {}
    }
  }
  return { code: 'failed', message: last || 'could not restore the original configuration' };
}

(async () => {
  let buffer = '';
  let job = null;
  let started = false;
  let finishing = null;
  let watchdogTimer = null;

  const finish = (why) => {
    if (finishing) return finishing;
    if (watchdogTimer) clearTimeout(watchdogTimer);
    if (!job) { process.exitCode = 0; return Promise.resolve(); }
    finishing = (async () => {
      const result = await restore(job);
      await send(Object.assign({ event: 'finished', reason: why }, result));
      process.exitCode = result.code === 'restored' || result.code === 'already-original' ? 0 : result.code === 'changed-externally' ? 2 : 1;
      setTimeout(() => process.exit(process.exitCode), 150).unref();
    })();
    return finishing;
  };

  const arm = async (text) => {
    if (started) return; started = true;
    try { job = JSON.parse(text); } catch (_) { await send({ event: 'finished', code: 'invalid-input' }); process.exitCode = 1; return; }
    if (!job || typeof job.original !== 'string' || typeof job.test !== 'string') { await send({ event: 'finished', code: 'invalid-input' }); process.exitCode = 1; return; }
    const limit = Math.max(500, Math.min(10000, Number(job.hardLimitMs) || 3000));
    watchdogTimer = setTimeout(() => { finish('deadline').catch(() => { process.exitCode = 1; }); }, limit);
    await send({ event: 'armed', hardLimitMs: limit });
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    if (finishing) return;
    buffer += chunk;
    const line = buffer.indexOf('\n');
    if (line < 0) return;
    const text = buffer.slice(0, line);
    buffer = buffer.slice(line + 1);
    if (!started) { arm(text).catch(() => { process.exitCode = 1; }); return; }
    let message = null;
    try { message = JSON.parse(text); } catch (_) {}
    if (!started) return;
    if (message && message.event === 'confirm' && !finishing && typeof message.test === 'string') {
      try { job.test = message.test; } catch (_) {}
      const limit = Number(message.hardLimitMs);
      if (limit > 0) {
        if (watchdogTimer) clearTimeout(watchdogTimer);
        watchdogTimer = setTimeout(() => { finish('deadline').catch(() => { process.exitCode = 1; }); }, Math.max(500, Math.min(10000, limit)));
      }
      return;
    }
    if (text.trim() === 'stop') finish('requested').catch(() => { process.exitCode = 1; });
  });
  process.stdin.on('end', () => { if (!started) process.exitCode = 0; else finish('parent-gone').catch(() => { process.exitCode = 1; }); });
  process.stdin.on('error', () => { if (started) finish('parent-gone').catch(() => { process.exitCode = 1; }); });
  process.on('SIGTERM', () => { if (started) finish('terminated').catch(() => { process.exitCode = 1; }); });
})();
