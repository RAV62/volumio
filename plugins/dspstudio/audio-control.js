'use strict';

// The Volumio plugin and Workbench share this one path to the audio service.
// Restarting CamillaDSP does not restart Volumio or invalidate page sessions.
const ACTIONS = Object.freeze({
  restartAudio: Object.freeze(['systemctl', 'restart', 'camilladsp.service']),
});
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_STDERR = 4000;

function controlError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

class AudioControl {
  constructor(options = {}) {
    this._spawn = options.spawn || require('child_process').spawn;
    this._execPath = options.execPath || '/usr/bin/sudo';
    this._timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    this._pending = null;
  }

  restartAudio() {
    return this._run('restartAudio');
  }

  _command(action) {
    // Volumio's plugin service already has passwordless sudo for this fixed
    // unit (the plugin uses the same direct sudo path for privileged apply).
    // A self-SSH hop needs an unrelated known_hosts entry and fails closed.
    return { file: this._execPath, args: ['-n', ...ACTIONS[action]] };
  }

  async _run(action) {
    if (this._pending) throw controlError('AUDIO_RESTARTING', 'An audio restart is already in progress');
    this._pending = action;
    try {
      await this._exec(action);
      return { ok: true, action };
    } finally {
      this._pending = null;
    }
  }

  _exec(action) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';
      let child;
      const finish = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error); else resolve();
      };
      const timer = setTimeout(() => {
        try { if (child) child.kill('SIGKILL'); } catch (_) { /* the child may already have exited */ }
        finish(controlError('AUDIO_RESTART_TIMEOUT', 'The audio service did not confirm the restart in time'));
      }, this._timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        // No shell: every executable and every argument comes from this module.
        const command = this._command(action);
        child = this._spawn(command.file, command.args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      } catch (error) {
        finish(controlError('AUDIO_RESTART_FAILED', `Could not start the restart helper: ${error.message || error}`));
        return;
      }
      if (child.stderr) {
        child.stderr.on('data', (chunk) => {
          if (stderr.length < MAX_STDERR) stderr += String(chunk).slice(0, MAX_STDERR - stderr.length);
        });
      }
      child.once('error', (error) => finish(controlError('AUDIO_RESTART_FAILED', `Restart helper failed: ${error.message || error}`)));
      child.once('close', (code, signal) => {
        if (code === 0) { finish(); return; }
        const detail = stderr.trim().replace(/\s+/g, ' ').slice(0, 500);
        finish(controlError('AUDIO_RESTART_FAILED', `CamillaDSP restart failed (${signal ? `signal ${signal}` : `exit ${code}`})${detail ? `: ${detail}` : ''}`));
      });
    });
  }
}

module.exports = { AudioControl };
